import React, {useState} from 'react';
import {Pressable, StyleSheet, View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {ScaledText} from '../ScaledText';
import {fonts, radii} from '../tokens';
import {useRevampTheme} from '../useRevampTheme';
import {displayDate} from '../credentialClaims';
import {AlertCircleIcon, CheckIcon, ShieldXIcon} from '../Icons';
import type {CredentialCardData} from '../useCredentialCard';
import type {
  PassportCheck,
  PassportView,
} from '../../../shared/dtc/passportView';
import {maskDocumentNumber} from '../../../shared/dtc/mrz/mrz';

type Row = {label: string; value: string; mono?: boolean; onPress?: () => void};

/**
 * The details page of a passport card: what the passport says, and what the wallet checked when
 * it read the chip. Takes the place of the generic credential information.
 */
export const PassportInformation: React.FC<{data: CredentialCardData}> = ({
  data,
}) => {
  const {t} = useTranslation('Dtc');
  const passport = data.passport;
  const [showNumber, setShowNumber] = useState(false);
  if (!passport) {
    return null;
  }
  const details: Row[] = [
    {label: t('view.fields.surname'), value: passport.surname},
    {label: t('view.fields.givenNames'), value: passport.givenNames},
    {label: t('view.fields.nationality'), value: passport.nationality},
    {
      label: t('view.fields.birthDate'),
      value: passport.birthDate ? displayDate(passport.birthDate) : '',
    },
    {
      label: t('view.fields.sex'),
      value: passport.sex ? t(`view.sex.${passport.sex}`) : '',
    },
  ];
  const documentRows: Row[] = [
    {
      label: t('view.fields.documentType'),
      value: t(`view.documentTypes.${passport.documentType}`),
    },
    {
      label: t('view.fields.documentNumber'),
      value: showNumber
        ? passport.documentNumber
        : maskDocumentNumber(passport.documentNumber),
      mono: true,
      onPress: () => setShowNumber(shown => !shown),
    },
    {label: t('view.fields.issuingCountry'), value: passport.issuingCountry},
    {
      label: t('view.fields.expiryDate'),
      value: passport.expiryDate ? displayDate(passport.expiryDate) : '',
    },
  ];
  return (
    <View style={{gap: 24}}>
      <Section title={t('view.sections.holder')} rows={details} />
      <Section title={t('view.sections.document')} rows={documentRows} />
      <ChecksSection passport={passport} />
    </View>
  );
};

const Section: React.FC<{title: string; rows: Row[]}> = ({title, rows}) => {
  const {c} = useRevampTheme();
  const shown = rows.filter(r => r.value);
  return (
    <View style={{gap: 10}}>
      <ScaledText style={[styles.sectionTitle, {color: c.ink}]}>
        {title}
      </ScaledText>
      <View
        style={[
          styles.infoCard,
          {backgroundColor: c.card, borderColor: c.line},
        ]}>
        {shown.map((row, i) => {
          const content = (
            <>
              <ScaledText style={[styles.infoLabel, {color: c.inkMuted}]}>
                {row.label}
              </ScaledText>
              <ScaledText
                style={[
                  row.mono ? styles.infoMono : styles.infoValue,
                  {color: c.ink},
                ]}>
                {row.value}
              </ScaledText>
            </>
          );
          const rowStyle = [
            styles.infoRow,
            i < shown.length - 1 && {
              borderBottomWidth: 1,
              borderBottomColor: c.line,
            },
          ];
          return row.onPress ? (
            <Pressable
              key={row.label}
              accessibilityRole="button"
              onPress={row.onPress}
              style={rowStyle}>
              {content}
            </Pressable>
          ) : (
            <View key={row.label} style={rowStyle}>
              {content}
            </View>
          );
        })}
      </View>
    </View>
  );
};

const ChecksSection: React.FC<{passport: PassportView}> = ({passport}) => {
  const {t} = useTranslation('Dtc');
  const {c} = useRevampTheme();
  const colour = (check: PassportCheck) =>
    check.tone === 'pass' ? c.pass : check.tone === 'fail' ? c.fail : c.warn;
  const icon = (check: PassportCheck) =>
    check.tone === 'pass' ? (
      <CheckIcon color={colour(check)} size={16} />
    ) : check.tone === 'fail' ? (
      <ShieldXIcon color={colour(check)} size={16} />
    ) : (
      <AlertCircleIcon color={colour(check)} size={16} />
    );
  return (
    <View style={{gap: 10}}>
      <ScaledText style={[styles.sectionTitle, {color: c.ink}]}>
        {t('view.sections.checks')}
      </ScaledText>
      <View
        style={[
          styles.infoCard,
          {backgroundColor: c.card, borderColor: c.line},
        ]}>
        {passport.checks.map((check, i) => (
          <View
            key={check.key}
            style={[
              styles.infoRow,
              i < passport.checks.length - 1 && {
                borderBottomWidth: 1,
                borderBottomColor: c.line,
              },
            ]}>
            <ScaledText style={[styles.infoLabel, {color: c.inkMuted}]}>
              {t(`view.checks.${check.key}`)}
            </ScaledText>
            <View style={styles.checkValue}>
              {icon(check)}
              <ScaledText style={[styles.infoValue, {color: colour(check)}]}>
                {t(`view.values.${check.value}`, check.params)}
              </ScaledText>
            </View>
          </View>
        ))}
      </View>
      <ScaledText style={[styles.note, {color: c.inkMuted}]}>
        {t('view.readOn', {date: displayDate(passport.readAt)})}
      </ScaledText>
      {passport.checks.some(
        check => check.key === 'issuer' && check.tone === 'pending',
      ) ? (
        <ScaledText style={[styles.note, {color: c.inkMuted}]}>
          {t('view.issuerPendingNote', {country: passport.issuingCountry})}
        </ScaledText>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  sectionTitle: {fontFamily: fonts.medium, fontSize: 18, lineHeight: 25.2},
  infoCard: {
    borderRadius: radii.surface,
    borderWidth: 1,
    paddingVertical: 4,
    paddingHorizontal: 16,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 12,
  },
  infoLabel: {fontFamily: fonts.regular, fontSize: 14, flexShrink: 1},
  infoValue: {
    fontFamily: fonts.medium,
    fontSize: 14,
    flexShrink: 1,
    textAlign: 'right',
  },
  infoMono: {
    fontFamily: fonts.mono,
    fontSize: 14,
    flexShrink: 1,
    textAlign: 'right',
  },
  checkValue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  note: {fontFamily: fonts.regular, fontSize: 13, lineHeight: 18},
});
