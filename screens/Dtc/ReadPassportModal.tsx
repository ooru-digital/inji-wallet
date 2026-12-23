import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {GlobalContext} from '../../shared/GlobalContext';
import {dtcCodec} from '../../shared/dtc/codec/DtcVcCodec';
import {isDtcAlreadyStored, saveDtcToWallet} from '../../shared/dtc/saveDtc';
import {
  HolderCheck,
  holderCheckAllowsSave,
  verifyPassportHolder,
} from '../../shared/dtc/face/verifyHolder';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import {useTranslation} from 'react-i18next';
import {Icon} from 'react-native-elements';
import {
  FieldError,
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
import {
  accessKeyFromManualEntry,
  formatYymmdd,
  ManualEntryErrors,
  maskDocumentNumber,
  MrzAccessKey,
} from '../../shared/dtc/mrz/mrz';
import {
  PassiveAuthCheck,
  PassportDetails,
  passportReader,
  PassportReaderErrorCode,
  ReadProgress,
  ReadResult,
  readerErrorCode,
  readerErrorDetail,
} from '../../modules/passportReader';
import {trustedCscaCertificates} from '../../shared/dtc/trust/cscaBundle';

type Step =
  | {name: 'entry'}
  | {name: 'reading'; progress?: ReadProgress}
  | {name: 'checking'}
  | {
      name: 'result';
      read: ReadResult;
      details: PassportDetails;
      passive: PassiveAuthCheck | null;
    }
  | {name: 'error'; code: PassportReaderErrorCode; detail?: string};

/**
 * Reads a passport chip over NFC and shows what it holds and how it checked out (ICAO DTC, first
 * step). Nothing is stored or sent: the MRZ and the chip data live in this screen's state only
 * and are dropped when it closes. Behind FEATURE_DTC.
 */
export const ReadPassportModal: React.FC<{
  visible: boolean;
  onClose: () => void;
  /** The passport was saved as a card; its key, so Home can show it. */
  onSaved?: (vcKey: string) => void;
}> = ({visible, onClose, onSaved}) => {
  const {t} = useTranslation('Dtc');
  const [step, setStep] = useState<Step>({name: 'entry'});
  const [fields, setFields] = useState({
    documentNumber: '',
    dateOfBirth: '',
    dateOfExpiry: '',
  });
  const [errors, setErrors] = useState<ManualEntryErrors>({});
  // The access key is kept only between "Scan chip" and the end of the read, so a lost
  // connection can be retried without typing the details again.
  const accessKey = useRef<MrzAccessKey | null>(null);
  const mounted = useRef(true);

  const reset = useCallback(() => {
    passportReader.cancel();
    accessKey.current = null;
    setFields({documentNumber: '', dateOfBirth: '', dateOfExpiry: ''});
    setErrors({});
    setStep({name: 'entry'});
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      passportReader.cancel();
      accessKey.current = null;
    };
  }, []);

  const close = () => {
    reset();
    onClose();
  };

  const startRead = useCallback(async () => {
    const key = accessKey.current;
    if (!key) {
      setStep({name: 'entry'});
      return;
    }
    if (!(await passportReader.isSupported())) {
      setStep({name: 'error', code: 'NFC_UNSUPPORTED'});
      return;
    }
    if (!(await passportReader.isEnabled())) {
      setStep({name: 'error', code: 'NFC_DISABLED'});
      return;
    }
    setStep({name: 'reading'});
    try {
      const read = await passportReader.read(key, progress => {
        if (mounted.current) {
          setStep({name: 'reading', progress});
        }
      });
      accessKey.current = null;
      if (!mounted.current) {
        return;
      }
      setStep({name: 'checking'});
      const [details, passive] = await Promise.all([
        passportReader.describe(read.dataGroups),
        passportReader
          .verifyPassive(read.dataGroups, trustedCscaCertificates())
          .catch(() => null),
      ]);
      if (mounted.current) {
        setStep({name: 'result', read, details, passive});
      }
    } catch (error) {
      if (mounted.current) {
        setStep({
          name: 'error',
          code: readerErrorCode(error),
          detail: readerErrorDetail(error),
        });
      }
    }
  }, []);

  const submit = () => {
    const outcome = accessKeyFromManualEntry(fields);
    if ('errors' in outcome) {
      setErrors(outcome.errors);
      return;
    }
    setErrors({});
    accessKey.current = outcome.key;
    startRead();
  };

  return (
    <PageModal visible={visible} onRequestClose={close}>
      <StepErrorBoundary onClose={close}>
        {step.name === 'entry' && (
          <EntryStep
            fields={fields}
            errors={errors}
            onChange={setFields}
            onSubmit={submit}
            onClose={close}
          />
        )}
        {(step.name === 'reading' || step.name === 'checking') && (
          <ReadingStep
            progress={step.name === 'reading' ? step.progress : undefined}
            checking={step.name === 'checking'}
            onCancel={() => {
              passportReader.cancel();
            }}
          />
        )}
        {step.name === 'result' && (
          <ResultStep
            read={step.read}
            details={step.details}
            passive={step.passive}
            onDone={close}
            onSaved={vcKey => {
              reset();
              onSaved?.(vcKey);
            }}
          />
        )}
        {step.name === 'error' && (
          <Page
            testID="dtcReadError"
            header={<PageHeader onClose={close} />}
            footer={
              <View style={styles.buttons}>
                {step.code === 'NFC_DISABLED' ? (
                  <PageButton
                    title={t('errors.openSettings')}
                    onPress={() => passportReader.openSettings()}
                  />
                ) : null}
                {step.code !== 'NFC_UNSUPPORTED' &&
                step.code !== 'ACCESS_DENIED' ? (
                  <PageButton
                    testID="dtcRetry"
                    title={t('errors.retry')}
                    variant={
                      step.code === 'NFC_DISABLED' ? 'outline' : 'primary'
                    }
                    onPress={startRead}
                  />
                ) : null}
                {step.code === 'ACCESS_DENIED' ||
                step.code === 'UNSUPPORTED_DOCUMENT' ? (
                  <PageButton
                    title={t('errors.editDetails')}
                    variant={
                      step.code === 'ACCESS_DENIED' ? 'primary' : 'outline'
                    }
                    onPress={() => setStep({name: 'entry'})}
                  />
                ) : null}
                <PageButton title={t('close')} variant="link" onPress={close} />
              </View>
            }>
            <PageHeading
              title={t(`errors.${step.code}.title`)}
              body={t(`errors.${step.code}.body`)}
            />
            {step.detail ? (
              <ScaledText style={styles.detail}>
                {t('errors.detail', {detail: step.detail})}
              </ScaledText>
            ) : null}
          </Page>
        )}
      </StepErrorBoundary>
    </PageModal>
  );
};

/**
 * A rendering error on these screens closes this flow with a message instead of taking the whole
 * app down (release builds end the app on an uncaught JS error).
 */
class StepErrorBoundary extends React.Component<
  {onClose: () => void; children: React.ReactNode},
  {failed: string | null}
> {
  state = {failed: null as string | null};

  static getDerivedStateFromError(error: unknown) {
    return {failed: (error as Error)?.name ?? 'Error'};
  }

  render() {
    if (this.state.failed) {
      return (
        <StepFailed
          detail={this.state.failed}
          onClose={() => {
            this.setState({failed: null});
            this.props.onClose();
          }}
        />
      );
    }
    return this.props.children;
  }
}

const StepFailed: React.FC<{detail: string; onClose: () => void}> = ({
  detail,
  onClose,
}) => {
  const {t} = useTranslation('Dtc');
  return (
    <Page
      header={<PageHeader onClose={onClose} />}
      footer={<PageButton title={t('close')} onPress={onClose} />}>
      <PageHeading
        title={t('errors.screen.title')}
        body={t('errors.screen.body')}
      />
      <ScaledText style={styles.detail}>
        {t('errors.detail', {detail})}
      </ScaledText>
    </Page>
  );
};

const EntryStep: React.FC<{
  fields: {documentNumber: string; dateOfBirth: string; dateOfExpiry: string};
  errors: ManualEntryErrors;
  onChange: (fields: {
    documentNumber: string;
    dateOfBirth: string;
    dateOfExpiry: string;
  }) => void;
  onSubmit: () => void;
  onClose: () => void;
}> = ({fields, errors, onChange, onSubmit, onClose}) => {
  const {t} = useTranslation('Dtc');
  const {c} = useRevampTheme();
  const input = (
    key: keyof typeof fields,
    props: Partial<React.ComponentProps<typeof TextInput>>,
  ) => (
    <View style={styles.field}>
      <ScaledText style={[styles.label, {color: c.ink}]}>
        {t(`entry.${key}.label`)}
      </ScaledText>
      <TextInput
        testID={`dtc_${key}`}
        style={[
          styles.input,
          {color: c.ink, borderColor: errors[key] ? c.fail : c.lineStrong},
        ]}
        placeholder={t(`entry.${key}.placeholder`)}
        placeholderTextColor={c.inkMuted}
        value={fields[key]}
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        onChangeText={value => onChange({...fields, [key]: value})}
        {...props}
      />
      <FieldError
        message={errors[key] ? t(`entry.${key}.${errors[key]}`) : undefined}
      />
    </View>
  );
  return (
    <Page
      testID="dtcEntry"
      header={<PageHeader title={t('title')} onClose={onClose} />}
      footer={
        <PageButton
          testID="dtcScanChip"
          title={t('entry.submit')}
          onPress={onSubmit}
        />
      }>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled">
          <PageHeading
            title={t('entry.heading')}
            body={t('entry.body')}
            align="left"
            size="medium"
          />
          {input('documentNumber', {
            autoCapitalize: 'characters',
            maxLength: 12,
          })}
          {input('dateOfBirth', {keyboardType: 'number-pad', maxLength: 10})}
          {input('dateOfExpiry', {keyboardType: 'number-pad', maxLength: 10})}
          <ScaledText style={[styles.note, {color: c.inkMuted}]}>
            {t('entry.privacy')}
          </ScaledText>
        </ScrollView>
      </KeyboardAvoidingView>
    </Page>
  );
};

/** Connections in a row with no new data before the reading screen switches to positioning tips. */
const WEAK_AFTER = 3;

const ReadingStep: React.FC<{
  progress?: ReadProgress;
  checking: boolean;
  onCancel: () => void;
}> = ({progress, checking, onCancel}) => {
  const {t} = useTranslation('Dtc');
  const {c} = useRevampTheme();
  const lost = progress?.step === 'RECONNECT';
  // After a few drops in a row that read nothing, say what to change rather than "hold still".
  const weak = lost && (progress?.attempt ?? 0) >= WEAK_AFTER;
  const status = checking
    ? t('reading.checking')
    : lost
    ? t('reading.lost')
    : !progress
    ? t('reading.waiting')
    : progress.step === 'READING' && progress.dataGroup
    ? t('reading.readingFile', {
        file: t(`files.${progress.dataGroup}`, {
          defaultValue: progress.dataGroup,
        }),
        percent: progress.percent ?? 0,
      })
    : t(`reading.steps.${progress.step}`);
  return (
    <Page
      testID="dtcReading"
      footer={
        checking ? undefined : (
          <PageButton
            title={t('cancel')}
            variant="outline"
            onPress={onCancel}
          />
        )
      }>
      <View style={styles.centre}>
        <SpinnerGlyph>
          {colour => (
            <Icon
              name="nfc"
              type="material-community"
              size={44}
              color={colour}
            />
          )}
        </SpinnerGlyph>
        <PageHeading
          title={
            weak
              ? t('reading.weakHeading')
              : lost
              ? t('reading.lostHeading')
              : t('reading.heading')
          }
          body={
            weak
              ? t('reading.weakBody')
              : lost
              ? t('reading.lostBody')
              : t('reading.body')
          }
        />
        <ScaledText
          accessibilityLiveRegion="polite"
          style={[styles.status, {color: c.azureInk}]}>
          {status}
        </ScaledText>
      </View>
    </Page>
  );
};

const ResultStep: React.FC<{
  read: ReadResult;
  details: PassportDetails;
  passive: PassiveAuthCheck | null;
  onDone: () => void;
  onSaved: (vcKey: string) => void;
}> = ({read, details, passive, onDone, onSaved}) => {
  const {appService} = useContext(GlobalContext);
  const [saveError, setSaveError] = useState<'duplicate' | 'failed' | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [holder, setHolder] = useState<HolderCheck | null>(null);
  // Only a passport whose data and signature checked out becomes a card.
  const canSave = !!passive?.dgHashesValid && !!passive?.sodSignatureValid;
  const save = async () => {
    const store = appService.children.get('store');
    const vcMeta = appService.children.get('vcMeta');
    if (!store || !vcMeta) {
      setSaveError('failed');
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      // Checked before the face check, so a passport already added doesn't ask for a selfie.
      if (
        isDtcAlreadyStored(vcMeta, dtcCodec.encode({read, details, passive}))
      ) {
        setSaveError('duplicate');
        return;
      }
      // The holder check: a live face against the chip photo, on this phone (ICAO DTC creation).
      const check = await verifyPassportHolder(
        details.photo?.mimeType === 'image/jpeg'
          ? details.photo.base64
          : undefined,
      );
      setHolder(check);
      if (!holderCheckAllowsSave(check)) {
        return;
      }
      const envelope = dtcCodec.encode({
        read,
        details,
        passive,
        holder: check.outcome === 'match' ? check : null,
      });
      onSaved(saveDtcToWallet({store, vcMeta}, envelope));
    } catch (e) {
      setSaveError('failed');
    } finally {
      setSaving(false);
    }
  };
  const {t} = useTranslation('Dtc');
  const {c} = useRevampTheme();
  const jpeg = details.photo?.mimeType === 'image/jpeg';
  type Tone = 'pass' | 'fail' | 'warn';
  const checks: {label: string; value: string; tone: Tone}[] = [
    {
      label: t('result.checks.dataIntegrity'),
      value: passive?.error
        ? t('result.checkError', {detail: passive.error})
        : passive
        ? passive.dgHashesValid
          ? t('result.pass')
          : t('result.altered')
        : t('result.notChecked'),
      tone: passive?.dgHashesValid ? 'pass' : passive ? 'fail' : 'warn',
    },
    {
      label: t('result.checks.signature'),
      value: passive?.sodSignatureValid ? t('result.pass') : t('result.fail'),
      tone: passive?.sodSignatureValid ? 'pass' : 'fail',
    },
    {
      label: t('result.checks.issuer'),
      value:
        passive?.dsRevocation === 'revoked'
          ? t('result.revoked')
          : passive?.dsChainValid === true
          ? passive.dsRevocation === 'good'
            ? t('result.trusted', {country: passive.dsCountry ?? ''})
            : t('result.trustedNoRevocation', {
                country: passive.dsCountry ?? '',
              })
          : passive?.dsChainValid === false
          ? t('result.untrusted')
          : t('result.trustListPending', {country: passive?.dsCountry ?? '—'}),
      tone:
        passive?.dsRevocation === 'revoked' || passive?.dsChainValid === false
          ? 'fail'
          : passive?.dsChainValid === true && passive.dsRevocation === 'good'
          ? 'pass'
          : 'warn',
    },
    {
      label: t('result.checks.chip'),
      value:
        read.chipAuthentication.method === 'NONE'
          ? t('result.chipNone')
          : t(
              read.chipAuthentication.success
                ? 'result.chipPass'
                : 'result.chipFail',
              {
                method: read.chipAuthentication.method,
              },
            ),
      tone:
        read.chipAuthentication.method === 'NONE'
          ? 'warn'
          : read.chipAuthentication.success
          ? 'pass'
          : 'fail',
    },
    {
      label: t('result.checks.holder'),
      value: saving
        ? t('result.holder.checking')
        : holder && holder.outcome !== 'cancelled'
        ? holder.outcome === 'match'
          ? t('result.holder.match')
          : holder.outcome === 'unavailable'
          ? t('result.notChecked')
          : t('result.fail')
        : t('result.holder.pending'),
      tone:
        holder?.outcome === 'match'
          ? 'pass'
          : holder && !['cancelled', 'unavailable'].includes(holder.outcome)
          ? 'fail'
          : 'warn',
    },
    {
      label: t('result.checks.access'),
      value: read.accessProtocol,
      tone: 'pass',
    },
  ];
  const toneColour = (tone: Tone) =>
    tone === 'pass' ? c.pass : tone === 'fail' ? c.fail : c.warn;
  const row = (label: string, value: string) => (
    <View style={styles.row} key={label}>
      <ScaledText style={[styles.rowLabel, {color: c.inkMuted}]}>
        {label}
      </ScaledText>
      <ScaledText style={[styles.rowValue, {color: c.ink}]}>{value}</ScaledText>
    </View>
  );
  return (
    <Page
      testID="dtcResult"
      header={<PageHeader title={t('result.title')} onClose={onDone} />}
      footer={
        <View style={styles.buttons}>
          {canSave ? (
            <PageButton
              testID="dtcAddToWallet"
              title={
                holder &&
                !holderCheckAllowsSave(holder) &&
                holder.outcome !== 'cancelled'
                  ? t('result.holder.retry')
                  : t('result.addToWallet')
              }
              loading={saving}
              disabled={saveError === 'duplicate'}
              onPress={save}
            />
          ) : null}
          <PageButton
            testID="dtcDone"
            title={canSave ? t('result.notNow') : t('result.done')}
            variant={canSave ? 'link' : 'primary'}
            onPress={onDone}
          />
        </View>
      }>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View
          style={[styles.card, {backgroundColor: c.card, borderColor: c.line}]}>
          <View style={styles.cardTop}>
            {jpeg ? (
              <Image
                accessibilityIgnoresInvertColors
                style={styles.photo}
                source={{
                  uri: `data:image/jpeg;base64,${details.photo?.base64 ?? ''}`,
                }}
              />
            ) : (
              <View
                style={[
                  styles.photo,
                  styles.photoMissing,
                  {borderColor: c.line},
                ]}>
                <ScaledText style={[styles.photoNote, {color: c.inkMuted}]}>
                  {details.photo ? t('result.photoJp2') : t('result.photoNone')}
                </ScaledText>
              </View>
            )}
            <View style={styles.fill}>
              <ScaledText style={[styles.name, {color: c.ink}]}>
                {details.givenNames} {details.surname}
              </ScaledText>
              <ScaledText style={[styles.sub, {color: c.inkMuted}]}>
                {t('result.passportOf', {state: details.issuingState})}
              </ScaledText>
            </View>
          </View>
          {row(
            t('result.fields.documentNumber'),
            maskDocumentNumber(details.documentNumber),
          )}
          {row(t('result.fields.nationality'), details.nationality)}
          {row(
            t('result.fields.dateOfBirth'),
            formatYymmdd(details.dateOfBirth, false),
          )}
          {row(
            t('result.fields.dateOfExpiry'),
            formatYymmdd(details.dateOfExpiry, true),
          )}
          {details.sex ? row(t('result.fields.sex'), details.sex) : null}
        </View>

        <ScaledText style={[styles.section, {color: c.ink}]}>
          {t('result.checksHeading')}
        </ScaledText>
        {checks.map(check => (
          <View style={styles.row} key={check.label}>
            <ScaledText style={[styles.rowLabel, {color: c.inkMuted}]}>
              {check.label}
            </ScaledText>
            <ScaledText
              style={[styles.rowValue, {color: toneColour(check.tone)}]}>
              {check.value}
            </ScaledText>
          </View>
        ))}
        {holder && holder.outcome !== 'match' ? (
          <ScaledText
            style={[
              styles.note,
              {
                color: ['unavailable', 'cancelled'].includes(holder.outcome)
                  ? c.warn
                  : c.fail,
              },
            ]}>
            {t(`result.holder.${holder.outcome}`)}
          </ScaledText>
        ) : null}
        {saveError ? (
          <ScaledText style={[styles.note, {color: c.fail}]}>
            {t(`result.saveError.${saveError}`)}
          </ScaledText>
        ) : null}
        <ScaledText style={[styles.note, {color: c.inkMuted}]}>
          {canSave ? t('result.saveNote') : t('result.cannotSave')}
        </ScaledText>
      </ScrollView>
    </Page>
  );
};

const styles = StyleSheet.create({
  detail: {
    fontFamily: fonts.regular,
    fontSize: 12,
    marginTop: 16,
    textAlign: 'center',
    color: '#8b877b',
  },
  fill: {flex: 1},
  scroll: {paddingHorizontal: 24, paddingBottom: 24},
  centre: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  buttons: {gap: 8},
  field: {marginTop: 16},
  label: {fontFamily: fonts.semibold, fontSize: 14, marginBottom: 6},
  input: {
    borderWidth: 1,
    borderRadius: radii.chip,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: fonts.medium,
    fontSize: 16,
  },
  note: {
    fontFamily: fonts.regular,
    fontSize: 13,
    marginTop: 20,
    lineHeight: 19,
  },
  status: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    marginTop: 16,
    textAlign: 'center',
  },
  card: {borderWidth: 1, borderRadius: radii.card, padding: 16, marginTop: 8},
  cardTop: {
    flexDirection: 'row',
    gap: 14,
    marginBottom: 12,
    alignItems: 'center',
  },
  photo: {width: 84, height: 108, borderRadius: 8},
  photoMissing: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
  },
  photoNote: {fontFamily: fonts.regular, fontSize: 11, textAlign: 'center'},
  name: {fontFamily: fonts.bold, fontSize: 18},
  sub: {fontFamily: fonts.regular, fontSize: 13, marginTop: 4},
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 12,
  },
  rowLabel: {fontFamily: fonts.regular, fontSize: 14, flexShrink: 1},
  rowValue: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    textAlign: 'right',
    flexShrink: 1,
  },
  section: {
    fontFamily: fonts.bold,
    fontSize: 16,
    marginTop: 24,
    marginBottom: 4,
  },
});
