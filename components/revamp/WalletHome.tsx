import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Pressable,
  RefreshControl,
  FlatList,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {ScaledText} from './ScaledText';
import {NewCardDot} from './NewCardDot';
import {useIsFocused, useNavigation} from '@react-navigation/native';
import {useTranslation} from 'react-i18next';
import {VCFormat} from '../../shared/VCFormat';
import {wt} from './walletText';
import {watchCardRemoval} from '../../shared/cardRemovedNotice';
import {Copilot} from '../ui/Copilot';
import {useCopilot} from 'react-native-copilot';
import {COPILOT_FINAL_STEP} from '../../shared/constants';
import {isSdJwtFormat} from '../../shared/VCFormat';
import {VCMetadata} from '../../shared/VCMetadata';
import {VCShareFlowType} from '../../shared/Utils';
import {BOTTOM_TAB_ROUTES} from '../../routes/routesConstants';
import {GlobalContext} from '../../shared/GlobalContext';
import {ScanEvents} from '../../machines/bleShare/scan/scanMachine';
import {VCItemEvents} from '../../machines/VerifiableCredential/VCItemMachine/VCItemMachine';
import {RemoveVcWarningOverlay} from '../../screens/Home/MyVcs/RemoveVcWarningOverlay';
import {HistoryTab} from '../../screens/Home/MyVcs/HistoryTab';
import {QrCodeOverlay} from '../QrCodeOverlay';
import {IssuerQrDialog} from '../IssuerQrCodeImage';
import {CardCarousel} from './CardCarousel';
import {frontCardFrame} from './carouselLayout';
import {CardLoader, LoadedCard} from './CardLoader';
import {
  holdBackgroundStatusChecks,
  preferBackgroundStatusCheck,
} from '../../machines/VerifiableCredential/VCItemMachine/backgroundStatusChecks';
import {useCardQr} from './useCardQr';
import {CredentialCardFront, isInactive, ScaledCard} from './CredentialCard';
import {
  Action,
  CredentialInformation,
  StatusNotice,
  StatusPill,
  StatusRow,
} from './CredentialParts';
import {CardActions, CredentialDetails} from './CredentialDetails';
import {
  ActivityIcon,
  ArrowRightIcon,
  ChevronIcon,
  FlipIcon,
  PinIcon,
  QrIcon,
  ShareIcon,
  TrashIcon,
} from './Icons';
import {Chip, WalletHeader} from './WalletHeader';
import {CARD_WIDTH, fonts, motion, radii, shadows} from './tokens';
import {useRevampTheme} from './useRevampTheme';
import {TAB_BAR_SPACE} from './RevampTabBar';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {setNfcCardInView} from '../../shared/mdoc/mdocNfcEngagement';

const RAIL_CARD_WIDTH = 212;
const RAIL_GAP = 12;
const RAIL_PADDING = 24;
const ALL = 'all';

interface HomeEntry {
  key: string;
  vcMetadata: VCMetadata;
  data?: LoadedCard['data'];
}

/** Long enough for a slow phone to draw the front card; the checks start anyway after it. */
const FRONT_CARD_MAX_HOLD_MS = 10_000;

const pluralCredentials = (n: number) =>
  n === 1 ? wt('home.credentialOne') : wt('home.credentialMany', {count: n});

/**
 * The revamped home: the wallet's credentials as a card carousel (or, once one is pinned, that card
 * on top with the rest in a rail), the active card's status, actions and information, search and
 * a details page per card.
 */
export const WalletHome: React.FC<{
  vcMetadatas: VCMetadata[];
  /** Lowercased searchable text of each credential's claims, by credential key. */
  searchIndex: Record<string, string>;
  refreshing: boolean;
  onRefresh: () => void;
  /** Asks how to add a credential: scan an offer or search the issuers. */
  onAdd?: () => void;
  /** The shown card is a tour step: while the tour is replayed from Settings, or until the
   * first-card tour has been shown. */
  isCardTourStep?: boolean;
  /** Show the card tour step on its own once a card is showing: the first card was added. */
  startCardTour?: boolean;
  /** A card to open the details page of once it has loaded, e.g. from a notification. */
  openVcKey?: string;
  onVcOpened?: () => void;
  /** A just-downloaded card: brought to the front and marked with a dot until it is opened. */
  highlightVcKey?: string;
  /** Called once the card is taken up, so returning here doesn't repeat it. */
  onHighlightTaken?: () => void;
  onNotifications: () => void;
  hasUnreadNotifications?: boolean;
}> = ({
  vcMetadatas,
  searchIndex,
  refreshing,
  onRefresh,
  onAdd,
  isCardTourStep = false,
  startCardTour = false,
  openVcKey,
  onVcOpened,
  highlightVcKey,
  onHighlightTaken,
  onNotifications,
  hasUnreadNotifications,
}) => {
  const {t, i18n} = useTranslation();
  const insets = useSafeAreaInsets();
  const {c, reduceMotion} = useRevampTheme();
  const navigation = useNavigation<any>();
  const {width} = useWindowDimensions();
  const {appService} = React.useContext(GlobalContext);
  const scanService = appService.children.get('scan')!;

  const [loaded, setLoaded] = useState<Record<string, LoadedCard>>({});
  const onLoaded = useCallback(
    (key: string, card: LoadedCard) =>
      setLoaded(prev => ({...prev, [key]: card})),
    [],
  );

  // The card step measures the card where it sits on screen, so a page scrolled down to the
  // card's details put the highlight off the top. Scroll back to the top when the tour starts
  // (the earlier steps aren't in this scroll view, so by the card step it has settled) and again if
  // the card step comes up some other way.
  const scrollRef = useRef<ScrollView>(null);
  const {
    copilotEvents,
    start: startTour,
    visible: isTourVisible,
  } = useCopilot();
  useEffect(() => {
    const scrollToTop = () =>
      scrollRef.current?.scrollTo({y: 0, animated: false});
    const onStepChange = (step?: {order?: number}) => {
      if (step?.order === COPILOT_FINAL_STEP) {
        scrollToTop();
      }
    };
    copilotEvents.on('start', scrollToTop);
    copilotEvents.on('stepChange', onStepChange);
    return () => {
      copilotEvents.off('start', scrollToTop);
      copilotEvents.off('stepChange', onStepChange);
    };
  }, [copilotEvents]);

  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState(ALL);
  // The chips are issuer names, which can change with the language.
  useEffect(() => setChip(ALL), [i18n.language]);
  const toggleSearch = () => {
    setSearching(s => !s);
    setQuery('');
    setChip(ALL);
  };

  const all = useMemo<HomeEntry[]>(
    () =>
      vcMetadatas.map(m => ({
        key: m.getVcKey(),
        vcMetadata: m,
        data: loaded[m.getVcKey()]?.data,
      })),
    [vcMetadatas, loaded],
  );
  const isPinned = (e: HomeEntry) => !!e.vcMetadata.isPinned;

  const chips: Chip[] = useMemo(() => {
    const byIssuer = new Map<string, number>();
    all.forEach(e => {
      const issuer = e.data?.issuerName;
      if (issuer) byIssuer.set(issuer, (byIssuer.get(issuer) ?? 0) + 1);
    });
    return [
      {key: ALL, label: wt('home.all'), count: all.length},
      ...[...byIssuer].map(([issuer, count]) => ({
        key: issuer,
        label: issuer,
        count,
      })),
    ];
  }, [all, i18n.language]);

  const visible = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter(e => {
      if (chip !== ALL && e.data?.issuerName !== chip) return false;
      if (!tokens.length) return true;
      const d = e.data;
      const text = [d?.title, d?.issuerName, searchIndex[e.key]]
        .join(' ')
        .toLowerCase();
      return tokens.every(t => text.includes(t));
    });
  }, [all, query, chip, searchIndex]);

  const pinnedEntry = all.find(isPinned);
  const rail = pinnedEntry
    ? visible.filter(e => e.key !== pinnedEntry.key)
    : [];

  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  let index = visible.findIndex(e => e.key === activeKey);
  if (index < 0) index = 0;
  const [flipped, setFlipped] = useState(false);
  const select = (k: number) => {
    setActiveKey(visible[k]?.key);
    setFlipped(false);
  };
  const activeEntry = visible[index];

  const [detailKey, setDetailKey] = useState<string | null>(null);
  const detailEntry = detailKey
    ? all.find(e => e.key === detailKey)
    : undefined;
  // One card back at a time: an mdoc back runs a Bluetooth session, and two would compete.
  const openDetails = (key: string) => {
    setFlipped(false);
    setDetailKey(key);
    markSeen(key);
  };

  const isOpenVcLoaded = !!(openVcKey && loaded[openVcKey]);
  useEffect(() => {
    if (!openVcKey || !isOpenVcLoaded) return;
    setActiveKey(openVcKey);
    openDetails(openVcKey);
    onVcOpened?.();
  }, [openVcKey, isOpenVcLoaded]);

  // The card the actions act on: the open details page's, else the carousel's active one.
  const targetEntry =
    detailEntry ?? (pinnedEntry && !searching ? pinnedEntry : activeEntry);
  const target = targetEntry ? loaded[targetEntry.key] : undefined;

  useEffect(() => {
    setNfcCardInView(targetEntry?.key ?? null);
    return () => setNfcCardInView(null);
  }, [targetEntry?.key]);

  useEffect(() => {
    navigation
      .getParent()
      ?.setOptions({tabBarStyle: {display: detailEntry ? 'none' : 'flex'}});
  }, [!!detailEntry]);

  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flash = (msg: string) => {
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(''), 2400);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const showPinned = !!pinnedEntry && !searching;

  /**
   * The most recently added card, marked with a dot until it is opened or flipped. Set by View
   * in Wallet on the "Added to your wallet" screen; the route param is cleared at once so coming
   * back here doesn't set it again.
   */
  const [newCardKey, setNewCardKey] = useState<string | null>(null);
  useEffect(() => {
    if (!highlightVcKey) {
      return;
    }
    setNewCardKey(highlightVcKey);
    onHighlightTaken?.();
    // A search or issuer filter left on could hide the new card, and the carousel would then
    // quietly show the first card instead. Clear them so the new card is among those shown.
    setSearching(false);
    setQuery('');
    setChip(ALL);
    // Brings the new card to the front of the carousel, face up.
    setActiveKey(highlightVcKey);
    setFlipped(false);
    setDetailKey(null);
  }, [highlightVcKey]);
  const markSeen = (key?: string) => {
    if (key && key === newCardKey) setNewCardKey(null);
  };

  /**
   * The card tour step, shown once after the first card is added. Waits until Home is the
   * screen in view (not under the "Added to your wallet" screen) and the front card has loaded,
   * so the highlight has a card to land on. Stopping the tour on this step marks it done
   * (INITIAL_DOWNLOAD_DONE in CopilotTooltip), so it doesn't come back.
   */
  const isFocused = useIsFocused();
  const frontCardKey = showPinned ? pinnedEntry?.key : activeEntry?.key;
  const isFrontCardLoaded = !!(frontCardKey && loaded[frontCardKey]);

  // The cards' status checks wait until the first front card has drawn, once per Home. Swiping
  // to a card that hasn't loaded, or can't, doesn't hold them again. A layout effect, so the
  // hold is in place before any card's own effect queues its check.
  const hasHeldForFrontCard = useRef(false);
  useLayoutEffect(() => {
    if (hasHeldForFrontCard.current || !frontCardKey || isFrontCardLoaded) {
      return;
    }
    hasHeldForFrontCard.current = true;
    return holdBackgroundStatusChecks(FRONT_CARD_MAX_HOLD_MS);
  }, [frontCardKey, isFrontCardLoaded]);
  // The card on screen is checked before the others, so its status settles first.
  useEffect(() => {
    if (frontCardKey) preferBackgroundStatusCheck(frontCardKey);
  }, [frontCardKey]);
  const hasStartedCardTour = useRef(false);
  useEffect(() => {
    if (
      !startCardTour ||
      hasStartedCardTour.current ||
      isTourVisible ||
      !isFocused ||
      !isFrontCardLoaded ||
      detailEntry ||
      searching
    ) {
      return;
    }
    hasStartedCardTour.current = true;
    startTour(t('copilot:cardTitle'));
  }, [startCardTour, isFocused, isFrontCardLoaded, !!detailEntry, searching]);

  const [qrFor, setQrFor] = useState<string | null>(null);
  // Which Show QR modal opened, chosen once when it opens: switching modals while one is open
  // would present the second while the first is still being dismissed, which iOS refuses.
  const [qrInIssuerDialog, setQrInIssuerDialog] = useState(false);
  // Whether the details page's card is showing its back.
  const [isDetailFlipped, setIsDetailFlipped] = useState(false);
  // The cards whose QR is in use (Show QR, or a card back showing). CredIssuer's QR is only looked
  // up for these, not for every card as the wallet opens.
  const issuerQrNeededKeys = new Set(
    [
      qrFor,
      flipped ? activeEntry?.key : null,
      isDetailFlipped ? detailKey : null,
    ].filter(Boolean),
  );
  const qrCard = qrFor ? loaded[qrFor] : undefined;
  const qrEntry = qrFor ? all.find(e => e.key === qrFor) : undefined;

  const actionsFor = ({key, vcMetadata}: HomeEntry): CardActions => {
    const card = loaded[key];
    // A passport card is not shared through these routes yet (see shared/shareability.ts).
    const isPassport = vcMetadata.format === VCFormat.icao_dtc_type1;
    const issuerQr = card?.data.issuerQr;
    // An SD-JWT shows only CredIssuer's QR, so with none (and no lookup pending) it has no Show QR.
    const hasQr =
      !isSdJwtFormat(vcMetadata.format) ||
      !!(issuerQr?.url || issuerQr?.isFetching);
    return {
      share: () => {
        if (isPassport) {
          flash(t('Dtc:card.shareLater'));
          return;
        }
        if (!card) return;
        const {serviceRefs, ...vcData} = card.service.getSnapshot().context;
        scanService.send(
          ScanEvents.SELECT_VC(vcData, VCShareFlowType.MINI_VIEW_SHARE),
        );
        navigation.navigate(BOTTOM_TAB_ROUTES.share);
      },
      showQr: hasQr
        ? () => {
            if (isPassport) {
              flash(t('Dtc:card.qrNotAvailable'));
              return;
            }
            // CredIssuer's page when the card has its QR or is still looking it up; it shows the
            // wallet-generated QR itself if the lookup then comes back empty.
            setQrInIssuerDialog(!!(issuerQr?.url || issuerQr?.isFetching));
            setQrFor(key);
          }
        : undefined,
      togglePin: () => {
        if (!card) return;
        const pinning = !vcMetadata.isPinned;
        card.service.send(VCItemEvents.PIN_CARD());
        flash(
          pinning
            ? wt('home.pinnedToTop', {title: card.data.title})
            : wt('home.unpinned'),
        );
      },
      // The item machine takes these only from its kebab-menu state, which the old card's menu opened.
      activity: () => {
        card?.service.send(VCItemEvents.KEBAB_POPUP());
        card?.service.send(VCItemEvents.SHOW_ACTIVITY());
      },
      remove: () => {
        // Removing used to end with the card just disappearing (credflow-api#5469). The Home tab
        // says so once the removal has finished; a cancel says nothing.
        if (card) {
          watchCardRemoval(card.service as any, card.data.title);
        }
        card?.service.send(VCItemEvents.KEBAB_POPUP());
        card?.service.send(VCItemEvents.REMOVE(vcMetadata));
      },
    };
  };

  const countText =
    visible.length === all.length
      ? pluralCredentials(all.length)
      : wt('home.shownOf', {visible: visible.length, total: all.length});

  return (
    <View style={{flex: 1, backgroundColor: c.canvas}}>
      {vcMetadatas.map(m => (
        <CardLoader
          key={m.getVcKey()}
          vcMetadata={m}
          onLoaded={onLoaded}
          issuerQrNeeded={issuerQrNeededKeys.has(m.getVcKey())}
        />
      ))}

      <WalletHeader
        countText={countText}
        onAvatar={() => navigation.navigate(BOTTOM_TAB_ROUTES.settings)}
        onAdd={onAdd}
        searching={searching}
        onToggleSearch={toggleSearch}
        search={{query, onQuery: setQuery, chips, chip, onChip: setChip}}
        onNotifications={onNotifications}
        hasUnreadNotifications={hasUnreadNotifications}
      />

      <ScrollView
        ref={scrollRef}
        style={{flex: 1}}
        contentContainerStyle={{paddingBottom: TAB_BAR_SPACE + insets.bottom}}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }>
        {visible.length === 0 && !showPinned ? (
          <NoResults
            onReset={() => {
              setQuery('');
              setChip(ALL);
            }}
          />
        ) : null}

        {showPinned && pinnedEntry ? (
          <>
            <PinnedCard
              entry={pinnedEntry}
              width={Math.min(CARD_WIDTH, width - 48)}
              actions={actionsFor(pinnedEntry)}
              onOpen={() => openDetails(pinnedEntry.key)}
              reduceMotion={reduceMotion}
              isCardTourStep={isCardTourStep}
              isNew={pinnedEntry.key === newCardKey}
            />
            <Rail entries={rail} onOpen={openDetails} newCardKey={newCardKey} />
          </>
        ) : visible.length > 0 ? (
          <>
            <View style={{marginTop: 18}}>
              <CardCarousel
                entries={visible}
                index={index}
                onIndexChange={select}
                flipped={flipped}
                onFlip={() => {
                  setFlipped(f => !f);
                  markSeen(activeEntry?.key);
                }}
                reduceMotion={reduceMotion}
                newCardKey={newCardKey}
              />
              {isCardTourStep ? (
                // An invisible box over the centre card, so the tour highlights the card
                // itself rather than the whole carousel strip.
                <Copilot
                  title={t('copilot:cardTitle')}
                  description={t('copilot:cardMessage')}
                  order={COPILOT_FINAL_STEP}
                  targetStyle={[styles.cardTourTarget, frontCardFrame(width)]}>
                  <View />
                </Copilot>
              ) : null}
            </View>
            <Pager count={visible.length} index={index} onSelect={select} />
            <View style={styles.hint}>
              <FlipIcon color={c.inkMuted} />
              <ScaledText style={[styles.hintText, {color: c.inkMuted}]}>
                {flipped ? wt('home.tapToSeeFront') : wt('home.tapToFlip')}
              </ScaledText>
            </View>
            {activeEntry && loaded[activeEntry.key] ? (
              <ActiveDetails
                cardKey={activeEntry.key}
                card={loaded[activeEntry.key]}
                pinned={isPinned(activeEntry)}
                actions={actionsFor(activeEntry)}
                reduceMotion={reduceMotion}
              />
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {toast ? <Toast message={toast} /> : null}

      {detailEntry && loaded[detailEntry.key] ? (
        <CredentialDetails
          key={detailEntry.key}
          data={loaded[detailEntry.key].data}
          pinned={isPinned(detailEntry)}
          actions={actionsFor(detailEntry)}
          onClosed={() => {
            setDetailKey(null);
            setIsDetailFlipped(false);
          }}
          onFlipChange={setIsDetailFlipped}
        />
      ) : null}

      {target && targetEntry ? (
        <>
          <RemoveVcWarningOverlay
            testID="removeVcWarningOverlay"
            service={target.service as never}
            vcMetadata={targetEntry.vcMetadata}
            card={target.data}
          />
          <HistoryTab
            service={target.service}
            vcMetadata={targetEntry.vcMetadata}
          />
        </>
      ) : null}
      {qrCard && qrEntry ? (
        // CredIssuer's own QR (its Claim 169 QR) when the card has one, since that is what
        // verifiers read; the wallet-generated QR otherwise, or if that image fails to load.
        qrInIssuerDialog ? (
          <IssuerCardQrDialog
            key={qrFor}
            card={qrCard}
            meta={qrEntry.vcMetadata}
            onClose={() => setQrFor(null)}
          />
        ) : isSdJwtFormat(qrEntry.vcMetadata.format) ? null : (
          <QrCodeOverlay
            verifiableCredential={qrCard.controller.credential}
            meta={qrEntry.vcMetadata}
            credentialName={qrCard.data.title}
            issuerLogoUrl={qrCard.data.issuerLogoUrl}
            showInlineQr={false}
            forceVisible
            onClose={() => setQrFor(null)}
          />
        )
      ) : null}
    </View>
  );
};

/**
 * CredIssuer's QR on its full-screen page. When the lookup ends with no QR, or the image fails to
 * load, the wallet-generated QR is built and shown on the same page instead of in another modal.
 * Keyed by card, so each card builds its own fallback.
 */
const IssuerCardQrDialog: React.FC<{
  card: LoadedCard;
  meta: VCMetadata;
  onClose: () => void;
}> = ({card, meta, onClose}) => {
  const issuerQr = card.data.issuerQr;
  const needsFallback = !issuerQr?.url && !issuerQr?.isFetching;
  const {qr: fallbackQr, failed: fallbackFailed} = useCardQr(
    meta,
    card.data.credential,
    needsFallback,
  );
  return (
    <IssuerQrDialog
      visible
      qrCodeUrl={issuerQr?.url ?? null}
      onClose={onClose}
      onLoadError={issuerQr?.onLoadError}
      fallbackQrValue={needsFallback ? fallbackQr : null}
      fallbackFailed={needsFallback && fallbackFailed}
      // An SD-JWT has no wallet-generated QR to fall back to.
      qrUnavailable={needsFallback && isSdJwtFormat(meta.format)}
      credentialName={card.data.title}
      issuerName={card.data.issuerName}
      issuerLogoUrl={card.data.issuerLogoUrl}
      holderName={card.data.holderName}
    />
  );
};

/** Title, status, actions and information for the carousel's active card; rises in on each change. */
const ActiveDetails: React.FC<{
  cardKey: string;
  card: LoadedCard;
  pinned: boolean;
  actions: CardActions;
  reduceMotion: boolean;
}> = ({cardKey, card, pinned, actions, reduceMotion}) => {
  const {c} = useRevampTheme();
  const rise = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) return;
    rise.setValue(0);
    Animated.timing(rise, {
      toValue: 1,
      ...motion.rise,
      useNativeDriver: true,
    }).start();
  }, [cardKey]);
  const {data} = card;
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      style={[
        styles.details,
        {
          opacity: rise,
          transform: [
            {
              translateY: rise.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
          ],
        },
      ]}>
      {isInactive(data.status) ? (
        <>
          <StatusRow data={data} />
          <StatusNotice data={data} />
        </>
      ) : (
        <View style={styles.titleRow}>
          <View style={{flex: 1, minWidth: 0, gap: 4}}>
            <ScaledText style={[styles.title, {color: c.ink}]}>
              {data.title}
            </ScaledText>
            {data.issuerName ? (
              <ScaledText style={[styles.sub, {color: c.inkMuted}]}>
                {data.issuerName}
              </ScaledText>
            ) : null}
          </View>
          <StatusPill status={data.status} />
        </View>
      )}

      <View style={styles.actions}>
        <Action
          label={wt('home.share')}
          primary
          disabled={isInactive(data.status)}
          onPress={actions.share}
          icon={col => <ShareIcon color={col} />}
        />
        {actions.showQr ? (
          <Action
            label={wt('home.showQr')}
            disabled={isInactive(data.status)}
            onPress={actions.showQr}
            icon={col => <QrIcon color={col} />}
          />
        ) : null}
        <Action
          label={pinned ? wt('home.unpin') : wt('home.pin')}
          onPress={actions.togglePin}
          icon={col => <PinIcon color={col} filled={pinned} />}
        />
        <Action
          label={wt('home.activity')}
          onPress={actions.activity}
          icon={col => <ActivityIcon color={col} />}
        />
      </View>

      <CredentialInformation data={data} />

      <Pressable
        onPress={actions.remove}
        style={styles.remove}
        accessibilityRole="button">
        <TrashIcon color={c.fail} />
        <ScaledText style={[styles.removeText, {color: c.fail}]}>
          {wt('home.removeFromWallet')}
        </ScaledText>
      </Pressable>
    </Animated.View>
  );
};

const PinnedCard: React.FC<{
  entry: {key: string; data?: LoadedCard['data']};
  width: number;
  actions: CardActions;
  onOpen: () => void;
  reduceMotion: boolean;
  /** Registers the card as the tour's card step; the carousel isn't shown to take it. */
  isCardTourStep: boolean;
  /** The most recently added card, marked with a dot. */
  isNew: boolean;
}> = ({entry, width, actions, onOpen, reduceMotion, isCardTourStep, isNew}) => {
  const {c} = useRevampTheme();
  const {t} = useTranslation();
  const rise = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(rise, {
      toValue: 1,
      duration: 450,
      easing: motion.settle.easing,
      useNativeDriver: true,
    }).start();
  }, []);
  if (!entry.data) return null;
  const card = (
    <Pressable
      onPress={onOpen}
      accessibilityLabel={wt('home.openDetails', {title: entry.data.title})}
      style={({pressed}) => [
        shadows.card,
        // Hugs the card: on wide screens the card stops at its design size, and a wrapper
        // stretched past it drew its shadow as a strip beside the card. Android also draws
        // elevation only behind a filled view.
        {
          width,
          alignSelf: 'center',
          borderRadius: radii.card,
          backgroundColor: c.card,
        },
        pressed && {transform: [{scale: 0.98}]},
      ]}>
      <ScaledCard width={width}>
        <CredentialCardFront data={entry.data} />
      </ScaledCard>
      {/* The Pressable is exactly the card's size, so the dot sits on the card's corner. */}
      {isNew ? <NewCardDot /> : null}
    </Pressable>
  );
  return (
    <Animated.View
      style={[
        styles.pinned,
        {
          opacity: rise,
          transform: [
            {
              translateY: rise.interpolate({
                inputRange: [0, 1],
                outputRange: [28, 0],
              }),
            },
            {
              scale: rise.interpolate({
                inputRange: [0, 1],
                outputRange: [0.95, 1],
              }),
            },
          ],
        },
      ]}>
      <View style={styles.pinnedHead}>
        <View style={styles.pinnedLabel}>
          <PinIcon color={c.azureInk} size={16} filled />
          <ScaledText style={[styles.pinnedText, {color: c.azureInk}]}>
            {wt('home.pinned')}
          </ScaledText>
        </View>
        <Pressable
          onPress={actions.togglePin}
          style={[
            styles.unpin,
            {borderColor: c.line, backgroundColor: c.card},
          ]}>
          <ScaledText style={[styles.unpinText, {color: c.ink}]}>
            {wt('home.unpin')}
          </ScaledText>
        </Pressable>
      </View>
      {isCardTourStep ? (
        <Copilot
          title={t('copilot:cardTitle')}
          description={t('copilot:cardMessage')}
          order={COPILOT_FINAL_STEP}>
          {card}
        </Copilot>
      ) : (
        card
      )}
      <View style={styles.pinnedButtons}>
        {actions.showQr ? (
          <Pressable
            onPress={actions.showQr}
            style={({pressed}) => [
              styles.bigBtn,
              shadows.raised,
              {backgroundColor: c.primary},
              pressed && styles.pressed,
            ]}>
            <QrIcon color={c.onPrimary} size={18} strokeWidth={1.6} />
            <ScaledText style={[styles.bigBtnText, {color: c.onPrimary}]}>
              {wt('home.showQr')}
            </ScaledText>
          </Pressable>
        ) : null}
        <Pressable
          onPress={actions.share}
          style={({pressed}) => [
            styles.bigBtn,
            {borderWidth: 1.5, borderColor: c.sel, backgroundColor: c.card},
            pressed && styles.pressed,
          ]}>
          <ShareIcon color={c.ink} size={18} strokeWidth={1.6} />
          <ScaledText style={[styles.bigBtnText, {color: c.ink}]}>
            {wt('home.share')}
          </ScaledText>
        </Pressable>
      </View>
    </Animated.View>
  );
};

const Rail: React.FC<{
  entries: {key: string; data?: LoadedCard['data']}[];
  onOpen: (key: string) => void;
  /** The most recently added card, marked with a dot. */
  newCardKey?: string | null;
}> = ({entries, onOpen, newCardKey}) => {
  const {c} = useRevampTheme();
  // The count and empty message cover every matching card; the list draws the loaded ones,
  // because its layout gives every row a full card's width.
  const loaded = entries.filter(e => e.data);
  return (
    <View style={styles.rail}>
      <View style={styles.railHead}>
        <ScaledText style={[styles.railTitle, {color: c.ink}]}>
          {wt('home.otherCredentials')}
        </ScaledText>
        <ScaledText style={[styles.railCount, {color: c.inkMuted}]}>
          {pluralCredentials(entries.length)}
        </ScaledText>
      </View>
      {/* Virtualised: with many cards, drawing every front at once made Home slow to open. */}
      <FlatList
        horizontal
        data={loaded}
        keyExtractor={railItemId}
        // Fixed-width cards, so the list can place them without measuring: no blank flashes on
        // fast scrolls. A row is just the card: the list's `gap` adds the space between rows.
        getItemLayout={(_, index) => ({
          length: RAIL_CARD_WIDTH,
          offset: RAIL_PADDING + index * (RAIL_CARD_WIDTH + RAIL_GAP),
          index,
        })}
        // The new-card dot isn't part of `entries`, so rows must re-render when it moves.
        extraData={newCardKey}
        initialNumToRender={3}
        windowSize={5}
        showsHorizontalScrollIndicator={false}
        snapToInterval={RAIL_CARD_WIDTH + RAIL_GAP}
        decelerationRate="fast"
        contentContainerStyle={styles.railList}
        ListEmptyComponent={
          entries.length === 0 ? (
            <ScaledText style={[styles.empty, {color: c.inkMuted}]}>
              {wt('home.noOtherMatch')}
            </ScaledText>
          ) : null
        }
        renderItem={({item: e}) =>
          e.data ? (
            <Pressable
              onPress={() => onOpen(e.key)}
              accessibilityLabel={wt('home.openDetails', {title: e.data.title})}
              style={({pressed}) => [
                {width: RAIL_CARD_WIDTH, gap: 8},
                pressed && {transform: [{scale: 0.98}]},
              ]}>
              <View style={[shadows.raised, {borderRadius: 10}]}>
                <ScaledCard width={RAIL_CARD_WIDTH}>
                  <CredentialCardFront data={e.data} />
                </ScaledCard>
                {e.key === newCardKey ? <NewCardDot size={16} /> : null}
              </View>
              <View style={{gap: 2, paddingHorizontal: 2}}>
                <ScaledText
                  numberOfLines={1}
                  style={[styles.railCardTitle, {color: c.ink}]}>
                  {e.data.title}
                </ScaledText>
                <ScaledText
                  numberOfLines={1}
                  style={[styles.railCount, {color: c.inkMuted}]}>
                  {e.data.issuerName}
                </ScaledText>
              </View>
            </Pressable>
          ) : null
        }
      />
      {entries.length > 0 ? (
        <View style={styles.railHint}>
          <ArrowRightIcon color={c.inkMuted} />
          <ScaledText style={[styles.railCount, {color: c.inkMuted}]}>
            {wt('home.swipeHint')}
          </ScaledText>
        </View>
      ) : null}
    </View>
  );
};

const NoResults: React.FC<{onReset: () => void}> = ({onReset}) => {
  const {c} = useRevampTheme();
  return (
    <View
      style={[
        styles.noResults,
        {borderColor: c.lineStrong, backgroundColor: c.sand},
      ]}>
      <ScaledText style={[styles.noResultsTitle, {color: c.ink}]}>
        {wt('home.noResultsTitle')}
      </ScaledText>
      <ScaledText style={[styles.noResultsText, {color: c.inkMuted}]}>
        {wt('home.noResultsText')}
      </ScaledText>
      <Pressable
        onPress={onReset}
        style={[
          styles.clearFilters,
          {borderColor: c.sel, backgroundColor: c.card},
        ]}>
        <ScaledText style={[styles.unpinText, {fontSize: 14, color: c.ink}]}>
          {wt('home.clearFilters')}
        </ScaledText>
      </Pressable>
    </View>
  );
};

const Toast: React.FC<{message: string}> = ({message}) => {
  const {c, reduceMotion} = useRevampTheme();
  const t = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(t, {
      toValue: 1,
      ...motion.rise,
      useNativeDriver: true,
    }).start();
  }, [message]);
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      pointerEvents="none"
      style={[
        styles.toast,
        {
          backgroundColor: c.primary,
          opacity: t,
          transform: [
            {
              translateY: t.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
          ],
        },
      ]}>
      <PinIcon color={c.onPrimary} size={16} filled />
      <ScaledText style={[styles.toastText, {color: c.onPrimary}]}>
        {message}
      </ScaledText>
    </Animated.View>
  );
};

/** Dots, the active one stretched into a pill, between previous and next buttons. */
const Pager: React.FC<{
  count: number;
  index: number;
  onSelect: (i: number) => void;
}> = ({count, index, onSelect}) => {
  const {c} = useRevampTheme();
  return (
    <View style={styles.pager}>
      <Pressable
        accessibilityLabel={wt('home.previousCredential')}
        onPress={() => index > 0 && onSelect(index - 1)}
        style={[
          styles.pagerBtn,
          {
            borderColor: c.line,
            backgroundColor: c.card,
            opacity: index > 0 ? 1 : 0.35,
          },
        ]}>
        <ChevronIcon direction="left" color={c.ink} />
      </Pressable>
      <View
        style={styles.dots}
        accessibilityLabel={wt('home.position', {index: index + 1, count})}>
        {Array.from({length: count}).map((_, i) => (
          <Dot key={i} active={i === index} />
        ))}
      </View>
      <Pressable
        accessibilityLabel={wt('home.nextCredential')}
        onPress={() => index < count - 1 && onSelect(index + 1)}
        style={[
          styles.pagerBtn,
          {
            borderColor: c.line,
            backgroundColor: c.card,
            opacity: index < count - 1 ? 1 : 0.35,
          },
        ]}>
        <ChevronIcon direction="right" color={c.ink} />
      </Pressable>
    </View>
  );
};

const Dot: React.FC<{active: boolean}> = ({active}) => {
  const {c, reduceMotion} = useRevampTheme();
  const w = useRef(new Animated.Value(active ? 22 : 6)).current;
  useEffect(() => {
    if (reduceMotion) w.setValue(active ? 22 : 6);
    else
      Animated.timing(w, {
        toValue: active ? 22 : 6,
        ...motion.pager,
        useNativeDriver: false,
      }).start();
  }, [active]);
  return (
    <Animated.View
      style={[styles.dot, {width: w, backgroundColor: active ? c.sel : c.line}]}
    />
  );
};

function railItemId(entry: {key: string}) {
  return entry.key;
}

const styles = StyleSheet.create({
  cardTourTarget: {position: 'absolute', pointerEvents: 'none'},
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    marginTop: 4,
  },
  pagerBtn: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: {flexDirection: 'row', alignItems: 'center', gap: 5},
  dot: {height: 6, borderRadius: radii.pill},
  hint: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 8,
  },
  hintText: {fontFamily: fonts.regular, fontSize: 12, lineHeight: 14.4},
  details: {marginTop: 16, marginHorizontal: 24, gap: 18},
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    fontFamily: fonts.medium,
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.4,
  },
  sub: {fontFamily: fonts.regular, fontSize: 14, lineHeight: 16.8},
  actions: {flexDirection: 'row', justifyContent: 'space-between', gap: 8},
  remove: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  removeText: {fontFamily: fonts.medium, fontSize: 16},
  pinned: {marginTop: 14, marginHorizontal: 24, gap: 12},
  pinnedHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pinnedLabel: {flexDirection: 'row', alignItems: 'center', gap: 6},
  pinnedText: {fontFamily: fonts.medium, fontSize: 13, lineHeight: 16},
  unpin: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    borderWidth: 1,
    justifyContent: 'center',
  },
  unpinText: {fontFamily: fonts.medium, fontSize: 13},
  pinnedButtons: {flexDirection: 'row', gap: 10, marginTop: 4},
  bigBtn: {
    flex: 1,
    height: 48,
    borderRadius: radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  bigBtnText: {fontFamily: fonts.medium, fontSize: 15},
  pressed: {transform: [{scale: 0.985}]},
  rail: {marginTop: 26, gap: 12},
  railHead: {
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  railTitle: {fontFamily: fonts.medium, fontSize: 18, lineHeight: 22},
  railCount: {fontFamily: fonts.regular, fontSize: 12, lineHeight: 14.4},
  // The top padding leaves room for the new-card dot, which sits over a card's top edge.
  railList: {
    gap: RAIL_GAP,
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: RAIL_PADDING,
  },
  railCardTitle: {fontFamily: fonts.medium, fontSize: 14, lineHeight: 17},
  railHint: {
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  empty: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    paddingVertical: 24,
  },
  noResults: {
    marginTop: 24,
    marginHorizontal: 24,
    paddingVertical: 28,
    paddingHorizontal: 24,
    borderRadius: 16,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    gap: 10,
  },
  noResultsTitle: {
    fontFamily: fonts.medium,
    fontSize: 18,
    lineHeight: 22,
    textAlign: 'center',
  },
  noResultsText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    textAlign: 'center',
  },
  clearFilters: {
    marginTop: 4,
    height: 44,
    paddingHorizontal: 18,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    justifyContent: 'center',
  },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: TAB_BAR_SPACE,
    height: 40,
    paddingHorizontal: 16,
    borderRadius: radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    ...shadows.card,
  },
  toastText: {fontFamily: fonts.medium, fontSize: 14},
});
