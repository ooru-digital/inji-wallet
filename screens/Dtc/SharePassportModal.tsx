import React, {useContext, useMemo, useState} from 'react';
import {Image, ScrollView, StyleSheet, View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {Icon} from 'react-native-elements';
import {GlobalContext} from '../../shared/GlobalContext';
import {storedDtcs} from '../../shared/dtc/saveDtc';
import type {DtcEnvelope} from '../../shared/dtc/codec/DtcVcCodec';
import {
  DtcPresentationRequest,
  parseDtcPresentationRequest,
  verifierHost,
} from '../../shared/dtc/present/dtcPresentationRequest';
import {
  buildDtcPresentation,
  declinedResponseBody,
  postResponse,
  presentationResponseBody,
} from '../../shared/dtc/present/dtcPresentation';
import {deviceSigner} from '../../shared/dtc/present/deviceKey';
import {
  HolderCheck,
  HolderCheckOutcome,
  holderCheckAllowsSave,
  verifyPassportHolder,
} from '../../shared/dtc/face/verifyHolder';
import {passportReader} from '../../modules/passportReader';
import {passportView} from '../../shared/dtc/passportView';
import {
  Page,
  PageButton,
  PageHeader,
  PageHeading,
  PageModal,
  SpinnerGlyph,
} from '../../components/revamp/Page';
import {ScaledText} from '../../components/revamp/ScaledText';
import {fonts, radii} from '../../components/revamp/tokens';
import {useRevampTheme} from '../../components/revamp/useRevampTheme';

type Step =
  | {name: 'consent'}
  | {name: 'face'}
  | {name: 'faceFailed'; outcome: HolderCheckOutcome}
  | {name: 'sending'}
  | {name: 'done'}
  | {name: 'error'; detail: string};

/** What a Type 1 DTC always carries: DG1 in full and the DG2 portrait, with the SOD. */
/** The chip portrait as JPEG base64: stored on the card, else converted from DG2 on the phone. */
async function portraitJpeg(
  passport: DtcEnvelope,
): Promise<string | undefined> {
  const face = passport.credentialSubject.face;
  if (face?.startsWith('data:image/jpeg;base64,')) {
    return face.slice('data:image/jpeg;base64,'.length);
  }
  const details = await passportReader.describe({
    DG1: passport.lds.DG1,
    DG2: passport.lds.DG2,
  });
  return details.photo?.mimeType === 'image/jpeg'
    ? details.photo.base64
    : undefined;
}

const SHARED_ITEMS = [
  'name',
  'nationality',
  'documentNumber',
  'dateOfBirth',
  'dateOfExpiry',
  'sex',
  'photo',
  'security',
] as const;

/**
 * Shares the passport (ICAO DTC-VC) with a verifier that asked for it over OpenID4VP: shows
 * who is asking and exactly what goes, and sends it only when the person agrees.
 */
export const SharePassportModal: React.FC<{
  requestUrl: string | null;
  onClose: () => void;
}> = ({requestUrl, onClose}) => {
  const {t} = useTranslation('Dtc');
  const {c} = useRevampTheme();
  const {appService} = useContext(GlobalContext);
  const [step, setStep] = useState<Step>({name: 'consent'});

  const request = useMemo((): DtcPresentationRequest | Error | null => {
    if (!requestUrl) return null;
    try {
      return parseDtcPresentationRequest(requestUrl);
    } catch (e) {
      return e as Error;
    }
  }, [requestUrl]);

  const passport = useMemo((): DtcEnvelope | null => {
    const vcMeta = appService.children.get('vcMeta');
    return vcMeta ? storedDtcs(vcMeta as any)[0] ?? null : null;
  }, [appService, requestUrl]);
  const view = passport ? passportView(passport) : null;

  const close = () => {
    setStep({name: 'consent'});
    onClose();
  };

  const share = async () => {
    if (!passport || !(request && !(request instanceof Error))) return;
    // Only the passport holder may share it: a live face check against the chip photo first.
    setStep({name: 'face'});
    let check: HolderCheck;
    try {
      check = await verifyPassportHolder(await portraitJpeg(passport));
    } catch {
      check = {
        outcome: 'unusable',
        liveness: false,
        method: 'biochq',
        checkedAt: '',
      };
    }
    if (!holderCheckAllowsSave(check)) {
      setStep(
        check.outcome === 'cancelled'
          ? {name: 'consent'}
          : {name: 'faceFailed', outcome: check.outcome},
      );
      return;
    }
    setStep({name: 'sending'});
    try {
      const presentation = await buildDtcPresentation(
        passport.dtcVc,
        request,
        await deviceSigner(),
        undefined,
        check.outcome === 'match'
          ? {
              method: 'biochq',
              liveness: check.liveness,
              face_match: true,
              checked_at: check.checkedAt,
            }
          : undefined,
      );
      const answer = await postResponse(
        request,
        presentationResponseBody(request, presentation),
      );
      setStep(
        answer.ok
          ? {name: 'done'}
          : {
              name: 'error',
              detail: t('share.httpError', {status: answer.status}),
            },
      );
    } catch (e: any) {
      setStep({name: 'error', detail: e?.message ?? String(e)});
    }
  };

  const decline = async () => {
    if (request && !(request instanceof Error)) {
      // Tell the verifier, so its page doesn't wait; failing to reach it changes nothing.
      postResponse(request, declinedResponseBody(request)).catch(
        () => undefined,
      );
    }
    close();
  };

  if (!requestUrl) return null;

  const body = () => {
    if (request instanceof Error || !request) {
      return (
        <Page
          header={<PageHeader onClose={close} />}
          footer={<PageButton title={t('close')} onPress={close} />}>
          <PageHeading
            title={t('share.badRequest.title')}
            body={t('share.badRequest.body')}
          />
          <ScaledText style={[styles.detail, {color: c.inkMuted}]}>
            {request instanceof Error ? request.message : ''}
          </ScaledText>
        </Page>
      );
    }
    if (!passport || !view) {
      return (
        <Page
          header={<PageHeader onClose={decline} />}
          footer={<PageButton title={t('close')} onPress={decline} />}>
          <PageHeading
            title={t('share.noPassport.title')}
            body={t('share.noPassport.body')}
          />
        </Page>
      );
    }
    if (step.name === 'face') {
      return (
        <Page>
          <View style={styles.centre}>
            <SpinnerGlyph>
              {colour => (
                <Icon
                  name="face-recognition"
                  type="material-community"
                  size={40}
                  color={colour}
                />
              )}
            </SpinnerGlyph>
            <PageHeading
              title={t('share.face.title')}
              body={t('share.face.body')}
            />
          </View>
        </Page>
      );
    }
    if (step.name === 'faceFailed') {
      return (
        <Page
          header={<PageHeader onClose={decline} />}
          footer={
            <View style={styles.buttons}>
              <PageButton title={t('result.holder.retry')} onPress={share} />
              <PageButton
                title={t('share.decline')}
                variant="link"
                onPress={decline}
              />
            </View>
          }>
          <PageHeading
            title={t('share.face.failedTitle')}
            body={t(`result.holder.${step.outcome}`)}
          />
        </Page>
      );
    }
    if (step.name === 'sending') {
      return (
        <Page>
          <View style={styles.centre}>
            <SpinnerGlyph>
              {colour => (
                <Icon
                  name="send"
                  type="material-community"
                  size={40}
                  color={colour}
                />
              )}
            </SpinnerGlyph>
            <PageHeading
              title={t('share.sending', {verifier: verifierHost(request)})}
            />
          </View>
        </Page>
      );
    }
    if (step.name === 'done') {
      return (
        <Page footer={<PageButton title={t('share.done')} onPress={close} />}>
          <View style={styles.centre}>
            <Icon
              name="check-decagram-outline"
              type="material-community"
              size={56}
              color={c.pass}
            />
            <PageHeading
              title={t('share.sent.title', {
                verifier: request.clientName ?? verifierHost(request),
              })}
              body={t('share.sent.body')}
            />
          </View>
        </Page>
      );
    }
    if (step.name === 'error') {
      return (
        <Page
          header={<PageHeader onClose={close} />}
          footer={
            <View style={styles.buttons}>
              <PageButton title={t('share.retry')} onPress={share} />
              <PageButton title={t('close')} variant="link" onPress={close} />
            </View>
          }>
          <PageHeading
            title={t('share.failed.title')}
            body={t('share.failed.body')}
          />
          <ScaledText style={[styles.detail, {color: c.inkMuted}]}>
            {step.detail}
          </ScaledText>
        </Page>
      );
    }
    return (
      <Page
        testID="dtcShareConsent"
        header={<PageHeader title={t('share.title')} onClose={decline} />}
        footer={
          <View style={styles.buttons}>
            <PageButton
              testID="dtcShareConfirm"
              title={t('share.confirm')}
              onPress={share}
            />
            <PageButton
              title={t('share.decline')}
              variant="link"
              onPress={decline}
            />
          </View>
        }>
        <ScrollView contentContainerStyle={styles.scroll}>
          <View
            style={[
              styles.card,
              {backgroundColor: c.card, borderColor: c.line},
            ]}>
            <ScaledText style={[styles.label, {color: c.inkMuted}]}>
              {t('share.requestedBy')}
            </ScaledText>
            <ScaledText style={[styles.verifier, {color: c.ink}]}>
              {request.clientName ?? verifierHost(request)}
            </ScaledText>
            <ScaledText style={[styles.host, {color: c.inkMuted}]}>
              {t('share.address', {host: verifierHost(request)})}
            </ScaledText>
            {request.purpose ? (
              <ScaledText style={[styles.purpose, {color: c.ink}]}>
                {t('share.purpose', {purpose: request.purpose})}
              </ScaledText>
            ) : null}
            <ScaledText style={[styles.note, {color: c.warn}]}>
              {t('share.nameNotVerified')}
            </ScaledText>
          </View>

          <View
            style={[
              styles.card,
              {backgroundColor: c.card, borderColor: c.line},
            ]}>
            <View style={styles.passport}>
              {passport.credentialSubject.face ? (
                <Image
                  accessibilityIgnoresInvertColors
                  style={styles.photo}
                  source={{uri: passport.credentialSubject.face}}
                />
              ) : null}
              <View style={styles.fill}>
                <ScaledText style={[styles.name, {color: c.ink}]}>
                  {view.fullName}
                </ScaledText>
                <ScaledText style={[styles.host, {color: c.inkMuted}]}>
                  {t('share.passportOf', {country: view.issuingCountry})}
                </ScaledText>
              </View>
            </View>
            <ScaledText style={[styles.label, {color: c.inkMuted}]}>
              {t('share.willShare')}
            </ScaledText>
            {SHARED_ITEMS.map(item => (
              <View key={item} style={styles.item}>
                <Icon
                  name="check"
                  type="material-community"
                  size={16}
                  color={c.ink}
                />
                <ScaledText style={[styles.itemText, {color: c.ink}]}>
                  {t(`share.items.${item}`)}
                </ScaledText>
              </View>
            ))}
            <ScaledText style={[styles.note, {color: c.inkMuted}]}>
              {t('share.allOrNothing')}
            </ScaledText>
            <ScaledText style={[styles.note, {color: c.inkMuted}]}>
              {t('share.faceFirst')}
            </ScaledText>
          </View>
        </ScrollView>
      </Page>
    );
  };

  return (
    <PageModal visible={!!requestUrl} onRequestClose={decline}>
      {body()}
    </PageModal>
  );
};

const styles = StyleSheet.create({
  scroll: {paddingBottom: 24, gap: 14},
  card: {borderWidth: 1, borderRadius: radii.surface, padding: 16, gap: 6},
  label: {fontFamily: fonts.regular, fontSize: 12, textTransform: 'none'},
  verifier: {fontFamily: fonts.semibold, fontSize: 18},
  host: {fontFamily: fonts.regular, fontSize: 13},
  purpose: {fontFamily: fonts.regular, fontSize: 14, marginTop: 6},
  note: {fontFamily: fonts.regular, fontSize: 12, marginTop: 8, lineHeight: 17},
  passport: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    marginBottom: 8,
  },
  photo: {width: 56, height: 72, borderRadius: 6},
  fill: {flex: 1},
  name: {fontFamily: fonts.semibold, fontSize: 16},
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  itemText: {fontFamily: fonts.regular, fontSize: 14},
  buttons: {gap: 8},
  centre: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16},
  detail: {
    fontFamily: fonts.regular,
    fontSize: 12,
    marginTop: 16,
    textAlign: 'center',
  },
});
