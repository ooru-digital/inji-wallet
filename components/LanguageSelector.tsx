import React, {useEffect, useState} from 'react';
import {
  AppState,
  I18nManager,
  Pressable,
  ScrollView,
  StyleSheet,
} from 'react-native';
import {useTranslation} from 'react-i18next';
import i18next, {i18n} from 'i18next';
import RNRestart from 'react-native-restart';
import {SUPPORTED_LANGUAGES} from '../i18n';
import {setItem} from '../machines/store';
import {
  consumeReopenLanguageList,
  discardLanguageRestartPass,
  grantLanguageRestartPass,
} from '../shared/languageRestartPass';
import {isAppLockedNow} from '../screens/Settings/autoLock';
import {
  ChoiceList,
  ChoiceRow,
  Page,
  PageHeader,
  PageModal,
} from './revamp/Page';
import {ScaledText} from './revamp/ScaledText';
import {fonts} from './revamp/tokens';
import {useRevampTheme} from './revamp/useRevampTheme';

/** The trigger opens a page listing the app's languages; choosing one applies it and goes back. */
export const LanguageSelector: React.FC<LanguageSelectorProps> = props => {
  const {i18n} = useTranslation();
  const {t} = useTranslation('SettingScreen');
  const {c} = useRevampTheme();
  const [isOpen, setIsOpen] = useState(false);

  // Back from the reload a switch to or from Arabic needs: show the list again, in the new
  // language, where the holder left it.
  useEffect(() => {
    if (consumeReopenLanguageList()) {
      setIsOpen(true);
    }
  }, []);

  return (
    <>
      <Pressable onPress={() => setIsOpen(true)}>
        {props.triggerComponent}
      </Pressable>
      <PageModal visible={isOpen} onRequestClose={() => setIsOpen(false)}>
        <Page
          testID="languages"
          header={
            <PageHeader title={t('language')} onBack={() => setIsOpen(false)} />
          }>
          <ScrollView contentContainerStyle={styles.content}>
            <ChoiceList>
              {Object.entries(SUPPORTED_LANGUAGES).map(([value, label]) => (
                <ChoiceRow
                  key={value}
                  testID={`language-${value}`}
                  label={label}
                  mark="check"
                  selected={i18n.language === value}
                  onPress={() => {
                    setIsOpen(false);
                    changeLanguage(i18n, value, {fromUnlockedWallet: true});
                  }}
                />
              ))}
            </ChoiceList>
            <ScaledText style={[styles.hint, {color: c.inkMuted}]}>
              {t('languageHint')}
            </ScaledText>
          </ScrollView>
        </Page>
      </PageModal>
    </>
  );
};

export const changeLanguage = async (
  i18n: i18n,
  language: string,
  options: {fromUnlockedWallet?: boolean} = {},
) => {
  if (language !== i18n.language) {
    await i18n.changeLanguage(language).then(async () => {
      await setItem('language', i18n.language, '');
      const isRTL = i18next.dir(language) === 'rtl';
      if (isRTL !== I18nManager.isRTL) {
        try {
          I18nManager.forceRTL(isRTL);
          setTimeout(() => {
            // From Settings the wallet is unlocked; let the reloaded app skip the lock screen
            // once and come back here. Onboarding has no lock to skip, so it sets no pass.
            // Checked right before the reload, not at the tap: if the app went to the
            // background or auto-lock locked it in the meantime, there's no pass. A failure
            // here still reloads, onto the lock screen.
            try {
              if (
                options.fromUnlockedWallet &&
                AppState.currentState === 'active' &&
                !isAppLockedNow()
              ) {
                grantLanguageRestartPass();
              }
            } catch (e) {
              console.warn('Could not set the language restart pass', e);
            }
            try {
              RNRestart.Restart();
            } catch (e) {
              // No reload: the pass would otherwise wait for a later start.
              discardLanguageRestartPass();
              throw e;
            }
          }, 150);
        } catch (e) {
          console.error('error while changing text direction ', e);
        }
      }
    });
  }
};

interface LanguageSelectorProps {
  triggerComponent: React.ReactElement;
}

const styles = StyleSheet.create({
  content: {paddingTop: 12, paddingBottom: 24, gap: 12},
  hint: {fontFamily: fonts.regular, fontSize: 13, paddingHorizontal: 4},
});
