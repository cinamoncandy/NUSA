import React, { useEffect, useMemo, useRef, useState } from "react";
import { settingsErrorCopy } from "./serverErrorCopy";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { DataRow, NusaButton, NusaCard, NusaTextField, StatusChip } from "./components";
import { InlineNotice, ScreenHeader, SegmentedControl } from "./uxPrimitives";
import { ConfirmAction } from "./confirmAction";
import { useTheme, type ThemePreference } from "./ThemeProvider";
import { DEFAULT_SETTINGS, normalizeInvestmentPercent, normalizeSettings, type AppSettings, type SettingsRepository, type ThemeSetting } from "./settings";
import { createCashInvestmentEnvelope } from "./capitalAllocationGuard";
import { describeCredentialFailure, InMemoryDashboardCredentialSession, shouldFallbackToMobileEnrollment } from "./dashboardCredentialSession";
import { loadPersonalPaperOperations, type PersonalPaperOperationsLoadResult } from "./personalPaperOperationsClient";
import { clearPaperConnectionVerification, connectPaperSessionSilently, getConfiguredPaperEndpoint, isPaperConnectionVerified, markPaperConnectionVerified, setConfiguredPaperEndpoint } from "./paperConnectionSession";
import { changeOperatorUserStatus, loadOperatorUsers, type OperatorUserAction, type OperatorUserRecord } from "./operatorUserAccessClient";
import { UpbitConnectionPanel } from "./upbitConnectionPanel";
import { resetUpbitReadOnlyState } from "./upbitReadOnlyAccount";
import { getOrCreateInstallationId } from "./installationIdentity";
import { mobileApprovedSession, type MobilePairingRequest } from "./mobileApprovedSessionBoundary";
import { MobileSessionRequestError } from "./mobileApprovedSession";
import { ownerDeviceCredential, type OwnerDeviceCredentialNative, type OwnerDeviceCredentialStatus } from "./ownerDeviceCredential";
import { OwnerConnectionExperience, type OwnerConnectionStage } from "./ownerConnectionExperience";
import { BUILD_SOURCE_SHA } from "./generatedBuildConfig";
import { startupTimingSummary } from "./startupTiming";
import { labelFont, readableFont } from "./designSystem";

interface SettingsViewProps { readonly repository: SettingsRepository; readonly onSignOut?: () => void; readonly exchangeCash?: number; readonly onCloudInvestmentPercentSave?: (investmentPercent: number) => Promise<void>; readonly onInvestmentPercentChanged?: (investmentPercent: number) => void; readonly credentialSession?: InMemoryDashboardCredentialSession; readonly canonicalEndpoint?: string | null; }
const allocationPresets = Object.freeze([{ key: "25", label: "25%" }, { key: "50", label: "50%" }, { key: "75", label: "75%" }, { key: "100", label: "100%" }]);
const telemetryItems = Object.freeze([{ key: "OFF", label: "끔" }, { key: "ON", label: "켬" }]);
const LOCAL_PAPER_INITIAL_CASH = 10_000_000;
const themePreference = (value: ThemeSetting): ThemePreference => value === "SYSTEM" ? "system" : value === "LIGHT" ? "light" : "dark";
const money = (value: number): string => `₩${Math.round(value).toLocaleString("ko-KR")}`;
const isDefinitiveDeviceTrustFailure = (error: unknown): boolean => error instanceof MobileSessionRequestError && (error.status === 401 || error.status === 403);
const actionFor = (user: OperatorUserRecord): readonly OperatorUserAction[] => user.status === "PENDING" ? ["APPROVE", "REJECT"] : user.status === "ACTIVE" ? ["SUSPEND"] : ["RESTORE"];
const actionLabel: Readonly<Record<OperatorUserAction, string>> = { APPROVE: "승인", REJECT: "거절", SUSPEND: "정지", RESTORE: "복구" };

/**
 * `errorDetail` renders beside the step that failed. The connection summary above already
 * carries the reason, but it sits several rows further up: an operator looking at the ERROR
 * chip saw only the step's own static description and had to know to scroll back for the
 * cause. The reason belongs next to the badge that reports the failure.
 */
function ConnectionStep({ index, title, detail, state, tone, errorDetail }: Readonly<{ index: string; title: string; detail: string; state: string; tone: "success" | "info" | "warning" | "danger" | "neutral"; errorDetail?: string }>) {
  const { theme } = useTheme();
  return <View style={[styles.connectionStep, { borderTopColor: theme.colors.border }]}>
    <View style={[styles.connectionIndex, { borderColor: theme.colors.borderStrong }]}><Text style={[styles.connectionIndexText, { color: theme.colors.textMuted }]}>{index}</Text></View>
    <View style={styles.connectionCopy}>
      <Text style={[styles.connectionTitle, { color: theme.colors.text }]}>{title}</Text>
      <Text style={[styles.connectionDetail, { color: theme.colors.textMuted }]}>{detail}</Text>
      {errorDetail ? <Text style={[styles.connectionError, { color: theme.colors.danger }]} testID="settings-connection-step-error">{errorDetail}</Text> : null}
    </View>
    <StatusChip label={state} tone={tone} />
  </View>;
}

export function SettingsView({ repository, onSignOut, exchangeCash = 0, onCloudInvestmentPercentSave, onInvestmentPercentChanged, credentialSession: sharedCredentialSession, canonicalEndpoint }: SettingsViewProps) {
  const { theme, setMode } = useTheme();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The rarely needed groups (telemetry, safety state, device info, operator users) start folded so the first screen stays short.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectionAttempted, setConnectionAttempted] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [investmentPercentDraft, setInvestmentPercentDraft] = useState(String(DEFAULT_SETTINGS.capitalAllocation.investmentPercent));
  const [connection, setConnection] = useState<PersonalPaperOperationsLoadResult>({ status: "NOT_CONFIGURED", reason: "Cloud PAPER connection is not configured." });
  const [operatorToken, setOperatorToken] = useState("");
  const [operatorUsers, setOperatorUsers] = useState<readonly OperatorUserRecord[]>([]);
  const [operatorError, setOperatorError] = useState<string | null>(null);
  const [operatorBusy, setOperatorBusy] = useState(false);
  const [installationId, setInstallationId] = useState<string | null>(null);
  const [pairing, setPairing] = useState<MobilePairingRequest | null>(null);
  const [ownerDeviceStatus, setOwnerDeviceStatus] = useState<OwnerDeviceCredentialStatus | null>(null);
  const [ownerDeviceBusy, setOwnerDeviceBusy] = useState(false);
  const [ownerAuthenticationFallback, setOwnerAuthenticationFallback] = useState(false);
  const [showRecoveryOptions, setShowRecoveryOptions] = useState(false);
  const [ownerPassword, setOwnerPassword] = useState("");
  const [currentOwnerPassword, setCurrentOwnerPassword] = useState("");
  const [newOwnerPassword, setNewOwnerPassword] = useState("");
  const [ownerPasswordChangeBusy, setOwnerPasswordChangeBusy] = useState(false);
  const [ownerPasswordChangeMessage, setOwnerPasswordChangeMessage] = useState<string | null>(null);
  const localCredentialSession = useMemo(() => new InMemoryDashboardCredentialSession(), []);
  const credentialSession = sharedCredentialSession ?? localCredentialSession;
  const savingRef = useRef(false);
  const connectionInFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    void repository.load().then(async (loaded) => {
      if (!active) return;
      const loadedSettings = normalizeSettings(loaded ?? DEFAULT_SETTINGS);
      const next = loadedSettings.paperEndpoint || !canonicalEndpoint ? loadedSettings : normalizeSettings({ ...loadedSettings, paperEndpoint: canonicalEndpoint });
      setConfiguredPaperEndpoint(next.paperEndpoint); setSettings(next); setEndpointDraft(next.paperEndpoint); setInvestmentPercentDraft(String(next.capitalAllocation.investmentPercent)); setMode(themePreference(next.theme)); onInvestmentPercentChanged?.(next.capitalAllocation.investmentPercent);
      if (!next.paperEndpoint || !credentialSession.isConfigured() || !isPaperConnectionVerified(next.paperEndpoint)) return;
      const result = await loadPersonalPaperOperations({ baseUrl: next.paperEndpoint, credentialProvider: credentialSession.credentialProvider });
      if (!active) return;
      if (result.status !== "READY") { credentialSession.clear(); clearPaperConnectionVerification(); }
      setConnection(result);
    }).catch((loadError) => { if (active) setError(loadError instanceof Error ? loadError.message : "Settings are unavailable."); });
    return () => { active = false; };
  }, [canonicalEndpoint, credentialSession, onInvestmentPercentChanged, repository, setMode]);

  useEffect(() => { let active = true; void getOrCreateInstallationId(AsyncStorage).then((value) => { if (active) setInstallationId(value); }).catch(() => { if (active) setInstallationId(null); }); return () => { active = false; }; }, []);
  const refreshOwnerDeviceStatus = async (): Promise<OwnerDeviceCredentialStatus | null> => {
    const native = ownerDeviceCredential();
    if (native == null) { setOwnerDeviceStatus(null); return null; }
    try { const status = await native.getSilentDeviceStatus(); setOwnerDeviceStatus(status); return status; }
    catch { setOwnerDeviceStatus(null); return null; }
  };
  useEffect(() => { void refreshOwnerDeviceStatus(); }, []);

  useEffect(() => {
    if (installationId == null || connection.status === "READY" || connectionInFlightRef.current) return;
    const endpoint = getConfiguredPaperEndpoint();
    const native = ownerDeviceCredential();
    if (endpoint == null || native == null) return;
    let active = true;
    connectionInFlightRef.current = true;
    setConnecting(true);
    void connectPaperSessionSilently(endpoint, { deviceId: installationId, native }).then(async (identity) => {
      if (!active || identity == null) return;
      const result = await loadPersonalPaperOperations({ baseUrl: endpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
      if (!active || result.status !== "READY") return;
      markPaperConnectionVerified(endpoint);
      setConnection(result);
      setConnectionAttempted(true);
      setOwnerAuthenticationFallback(false);
    }).catch((connectionError) => {
      if (active) setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(connectionError) });
    }).finally(() => {
      if (active) { connectionInFlightRef.current = false; setConnecting(false); }
    });
    return () => { active = false; connectionInFlightRef.current = false; };
  }, [canonicalEndpoint, credentialSession, installationId, settings?.paperEndpoint]);



  useEffect(() => {
    if (pairing != null || installationId == null) return;
    const endpoint = getConfiguredPaperEndpoint();
    if (endpoint == null) return;
    let active = true;
    void mobileApprovedSession().restorePendingPairing(endpoint, installationId).then((restored) => {
      if (active && restored != null) {
        setPairing(restored);
        setConnection({ status: "NOT_CONFIGURED", reason: "소유자 승인을 기다리고 있습니다." });
      }
    }).catch(() => { /* secure storage is unavailable or invalid; pairing remains fail-closed */ });
    return () => { active = false; };
  }, [canonicalEndpoint, installationId, pairing, settings?.paperEndpoint]);

  useEffect(() => {
    if (pairing == null || installationId == null) return;
    const endpoint = getConfiguredPaperEndpoint();
    if (endpoint == null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const verify = async (): Promise<void> => {
      try {
        const status = await mobileApprovedSession().pairingStatus(endpoint, pairing.requestId, installationId);
        if (cancelled) return;
        if (status.state === "APPROVED") {
          await mobileApprovedSession().exchangePairing(endpoint, pairing.requestId, installationId);
          const result = await loadPersonalPaperOperations({ baseUrl: endpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
          if (cancelled) return;
          if (result.status !== "READY") throw new Error(result.reason);
          markPaperConnectionVerified(endpoint);
          setConnection(result); setPairing(null); setConnectionAttempted(true); setError(null);
          return;
        }
        if (status.state === "EXPIRED" || status.state === "CONSUMED") {
          await mobileApprovedSession().clearPendingPairing();
          setPairing(null); setConnection({ status: "NOT_CONFIGURED", reason: "연결 요청이 만료되었거나 이미 사용되었습니다. 새 요청을 시작하세요." });
          return;
        }
      } catch (pairingError) {
        if (!cancelled) {
          const status = pairingError instanceof Error && "status" in pairingError ? Number((pairingError as { status?: unknown }).status) : 0;
          if ([400, 401, 404].includes(status)) {
            await mobileApprovedSession().clearPendingPairing();
            setPairing(null);
          } else {
            timer = setTimeout(() => { void verify(); }, 3_000);
          }
          setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(pairingError) });
        }
        return;
      }
      if (!cancelled) timer = setTimeout(() => { void verify(); }, 3_000);
    };
    void verify();
    return () => { cancelled = true; if (timer != null) clearTimeout(timer); };
  }, [credentialSession, installationId, pairing]);

  const persist = async (next: AppSettings): Promise<boolean> => {
    if (savingRef.current) return false;
    savingRef.current = true; setSaving(true);
    try {
      const normalized = normalizeSettings(next);
      const allocationChanged = normalized.capitalAllocation.investmentPercent !== settings?.capitalAllocation.investmentPercent;
      if (allocationChanged && onCloudInvestmentPercentSave && connection.status === "READY") await onCloudInvestmentPercentSave(normalized.capitalAllocation.investmentPercent);
      await repository.save(normalized);
      setConfiguredPaperEndpoint(normalized.paperEndpoint); setSettings(normalized); setEndpointDraft(normalized.paperEndpoint); setInvestmentPercentDraft(String(normalized.capitalAllocation.investmentPercent)); setError(null);
      if (allocationChanged) onInvestmentPercentChanged?.(normalized.capitalAllocation.investmentPercent);
      return true;
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : "Settings could not be saved."); return false; }
    finally { savingRef.current = false; setSaving(false); }
  };
  const isBusyNow = () => savingRef.current || connectionInFlightRef.current || operatorBusy || ownerDeviceBusy;
  const updateUsageTelemetry = (next: "OFF" | "ON") => { if (!settings || isBusyNow()) return; void persist({ ...settings, usageTelemetry: { enabled: next === "ON" } }); };
  const saveInvestmentPercent = async (raw = investmentPercentDraft) => { if (!settings || isBusyNow()) return; try { const value = normalizeInvestmentPercent(Number(raw)); setInvestmentPercentDraft(String(value)); await persist({ ...settings, capitalAllocation: { investmentPercent: value } }); } catch (allocationError) { setError(allocationError instanceof Error ? allocationError.message : "Investment allocation is invalid."); } };
  const requestPaperConnection = async () => {
    if (settings == null || isBusyNow()) return;
    connectionInFlightRef.current = true; setConnectionAttempted(true); setConnecting(true); setError(null);
    try {
      if (!await persist({ ...settings, paperEndpoint: endpointDraft })) return;
      const configuredEndpoint = getConfiguredPaperEndpoint();
      if (!configuredEndpoint) throw new Error("Cloud PAPER endpoint is not configured.");
      if (installationId == null) throw new Error("Secure installation identity is unavailable.");
      const native = ownerDeviceCredential();
      const status = await refreshOwnerDeviceStatus();
      if (native != null && status?.available === true && status.credentialId != null) {
        await connectPaperSessionSilently(configuredEndpoint, { deviceId: installationId, native });
        const result = await loadPersonalPaperOperations({ baseUrl: configuredEndpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
        if (result.status !== "READY") throw new Error(result.reason);
        markPaperConnectionVerified(configuredEndpoint); setConnection(result); setPairing(null); setOwnerAuthenticationFallback(false);
        return;
      }
      credentialSession.clear(); clearPaperConnectionVerification();
      setConnection({ status: "NOT_CONFIGURED", reason: "소유자 확인 후 이 휴대폰을 먼저 등록하세요." });
    } catch (connectionError) {
      if (isDefinitiveDeviceTrustFailure(connectionError)) {
        credentialSession.clear();
        clearPaperConnectionVerification();
        setOwnerAuthenticationFallback(true);
      } else {
        // 429/network/5xx is a transport/session recovery state, not loss of device registration.
        setOwnerAuthenticationFallback(false);
      }
      setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(connectionError) });
    }
    finally { connectionInFlightRef.current = false; setConnecting(false); }
  };
  const requestRecoveryPairing = async () => {
    if (settings == null || isBusyNow()) return;
    connectionInFlightRef.current = true; setConnectionAttempted(true); setConnecting(true); setError(null);
    try {
      if (!await persist({ ...settings, paperEndpoint: endpointDraft })) return;
      const configuredEndpoint = getConfiguredPaperEndpoint();
      if (!configuredEndpoint) throw new Error("Cloud PAPER endpoint is not configured.");
      if (installationId == null) throw new Error("Secure installation identity is unavailable.");
      const request = await mobileApprovedSession().startPairing(configuredEndpoint, installationId);
      setPairing(request); setShowRecoveryOptions(true); setConnection({ status: "NOT_CONFIGURED", reason: "복구 연결 승인을 기다리고 있습니다." });
    } catch (connectionError) { setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(connectionError) }); }
    finally { connectionInFlightRef.current = false; setConnecting(false); }
  };
  const enrollThisPhone = async () => {
    if (settings == null || isBusyNow()) return;
    connectionInFlightRef.current = true; setOwnerDeviceBusy(true); setConnectionAttempted(true); setError(null);
    try {
      if (!await persist({ ...settings, paperEndpoint: endpointDraft })) return;
      const configuredEndpoint = getConfiguredPaperEndpoint();
      const native: OwnerDeviceCredentialNative | null = ownerDeviceCredential();
      if (!configuredEndpoint) throw new Error("Cloud PAPER endpoint is not configured.");
      if (installationId == null || native == null) throw new Error("이 기기에서는 소유자 기기 자격 증명을 사용할 수 없습니다.");
      await mobileApprovedSession().signInWithOwnerPasswordAndEnrollSilentDeviceCredential(configuredEndpoint, ownerPassword, installationId, native);
      const result = await loadPersonalPaperOperations({ baseUrl: configuredEndpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
      if (result.status !== "READY") throw new Error(result.reason);
      markPaperConnectionVerified(configuredEndpoint); setConnection(result); setOwnerPassword(""); setOwnerAuthenticationFallback(false); await refreshOwnerDeviceStatus();
    } catch (connectionError) { setOwnerPassword(""); setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(connectionError) }); }
    finally { setOwnerPassword(""); connectionInFlightRef.current = false; setOwnerDeviceBusy(false); }
  };
  const changeOwnerPassword = async () => {
    const endpoint = getConfiguredPaperEndpoint();
    if (endpoint == null || ownerPasswordChangeBusy) return;
    setOwnerPasswordChangeBusy(true); setOwnerPasswordChangeMessage(null);
    try {
      await mobileApprovedSession().changeOwnerPassword(endpoint, currentOwnerPassword, newOwnerPassword);
      setCurrentOwnerPassword(""); setNewOwnerPassword(""); setOwnerPasswordChangeMessage("비밀번호를 변경했습니다.");
    } catch { setCurrentOwnerPassword(""); setNewOwnerPassword(""); setOwnerPasswordChangeMessage("현재 비밀번호를 확인한 뒤 다시 시도하세요."); }
    finally { setOwnerPasswordChangeBusy(false); }
  };
  /** Secondary compatibility path for previously issued one-time credentials. */
  const testConnection = async () => {
    if (settings == null || isBusyNow()) return;
    connectionInFlightRef.current = true; setConnectionAttempted(true); setConnecting(true); setError(null);
    try {
      if (!await persist({ ...settings, paperEndpoint: endpointDraft })) return;
      const configuredEndpoint = getConfiguredPaperEndpoint();
      if (!configuredEndpoint) { credentialSession.clear(); clearPaperConnectionVerification(); setConnection({ status: "NOT_CONFIGURED", reason: "Cloud PAPER endpoint is not configured." }); return; }
      credentialSession.clear(); clearPaperConnectionVerification(); setConnection({ status: "NOT_CONFIGURED", reason: "Cloud PAPER connection verification is in progress." });
      // A one-time bootstrap token is opaque and intentionally has no mandatory prefix. Try the
      // least-authority bootstrap exchange first. If the value is instead an approved user's
      // credential, bootstrap fails closed without persisting it and we then perform self-enrollment.
      credentialSession.connect(tokenDraft);
      let result = await loadPersonalPaperOperations({ baseUrl: configuredEndpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
      if (shouldFallbackToMobileEnrollment(tokenDraft, result.status === "READY")) {
        if (installationId == null) throw new Error("Secure installation identity is unavailable.");
        credentialSession.clear();
        await credentialSession.enroll(tokenDraft, installationId);
        result = await loadPersonalPaperOperations({ baseUrl: configuredEndpoint, credentialProvider: credentialSession.credentialProvider, allowUnverifiedEndpoint: true });
      }
      if (result.status === "READY") { markPaperConnectionVerified(configuredEndpoint); setTokenDraft(""); } else { credentialSession.clear(); clearPaperConnectionVerification(); }
      setConnection(result);
    } catch (connectionError) { credentialSession.clear(); clearPaperConnectionVerification(); setConnection({ status: "NOT_CONFIGURED", reason: describeCredentialFailure(connectionError) }); }
    finally { connectionInFlightRef.current = false; setConnecting(false); }
  };
  const disconnect = () => { if (isBusyNow()) return; setPairing(null); void mobileApprovedSession().clearPendingPairing(); credentialSession.clear(); clearPaperConnectionVerification(); setConnectionAttempted(false); setTokenDraft(""); setConnection({ status: "NOT_CONFIGURED", reason: "Cloud PAPER 보안 세션을 해제했습니다. LOCAL PAPER는 계속 사용할 수 있습니다." }); };
  const refreshOperatorUsers = async (): Promise<void> => {
    const baseUrl = getConfiguredPaperEndpoint() ?? endpointDraft.trim();
    if (!baseUrl) { setOperatorError("운영자 기능을 쓰려면 서버 주소를 먼저 설정하세요."); return; }
    setOperatorBusy(true);
    try { const snapshot = await loadOperatorUsers(baseUrl, operatorToken); setOperatorUsers(snapshot.users); setOperatorError(null); }
    catch (loadError) { setOperatorUsers([]); setOperatorError(loadError instanceof Error ? loadError.message : "사용자 목록을 불러올 수 없습니다."); }
    finally { setOperatorBusy(false); }
  };
  const applyOperatorAction = async (user: OperatorUserRecord, action: OperatorUserAction): Promise<void> => {
    const baseUrl = getConfiguredPaperEndpoint() ?? endpointDraft.trim();
    if (!baseUrl) { setOperatorError("운영자 기능을 쓰려면 서버 주소를 먼저 설정하세요."); return; }
    setOperatorBusy(true);
    try { await changeOperatorUserStatus(baseUrl, operatorToken, user.id, action); const snapshot = await loadOperatorUsers(baseUrl, operatorToken); setOperatorUsers(snapshot.users); setOperatorError(null); }
    catch (actionError) { setOperatorError(actionError instanceof Error ? actionError.message : "사용자 상태를 변경할 수 없습니다."); }
    finally { setOperatorBusy(false); }
  };
  const resetSettings = () => { if (!settings || isBusyNow()) return; const previousTheme = settings.theme; setPairing(null); void mobileApprovedSession().clearPendingPairing(); credentialSession.clear(); clearPaperConnectionVerification(); resetUpbitReadOnlyState(); setConnectionAttempted(false); setTokenDraft(""); setOperatorToken(""); setOperatorUsers([]); setOperatorError(null); setMode("dark"); void persist(DEFAULT_SETTINGS).then((saved) => { if (!saved) setMode(themePreference(previousTheme)); else setConnection({ status: "NOT_CONFIGURED", reason: "Cloud PAPER는 선택 사항입니다." }); }); };
  const signOutLocal = () => { if (!isBusyNow()) { setOperatorToken(""); onSignOut?.(); } };

  if (error && settings === null) return <View style={styles.state} testID="settings-error"><InlineNotice title="설정을 불러올 수 없습니다" detail={settingsErrorCopy(error)} tone="danger" /></View>;
  if (settings === null) return <View style={styles.state} testID="settings-loading"><ActivityIndicator color={theme.colors.primary} /><Text style={[styles.title, { color: theme.colors.text }]}>설정을 불러오는 중</Text></View>;
  const busy = saving || connecting || operatorBusy || ownerDeviceBusy;
  const connectionFailed = connectionAttempted && !connecting && connection.status !== "READY";
  const cloudConnectionTone = connecting ? "info" : connection.status === "READY" ? "success" : connectionFailed || connection.status === "UNAVAILABLE" ? "danger" : "warning";
  const cloudConnectionLabel = connecting ? "VERIFYING" : connection.status === "READY" ? "VERIFIED" : connectionFailed || connection.status === "UNAVAILABLE" ? "RETRY" : "NOT CONNECTED";
  const ownerCredentialReady = ownerDeviceStatus?.available === true && ownerDeviceStatus.credentialId != null;
  const ownerConnectionStage: OwnerConnectionStage = connection.status === "READY" ? "COMPLETE" : connecting || ownerDeviceBusy ? "SECURE_SESSION" : connectionFailed ? "BLOCKED" : ownerCredentialReady ? "VERIFY_OWNER" : "VERIFY_DEVICE";
  const cloudConnectionDetail = connecting || ownerDeviceBusy ? "서버, 소유자 기기 인증과 모의투자 기록을 확인하고 있습니다." : connection.status === "READY" ? `${connection.snapshot.operations.runtimeState} · ${connection.snapshot.operations.transport}` : connectionFailed ? connection.reason : ownerCredentialReady ? "소유자 인증 한 번으로 이 기기의 PAPER 보안 세션을 시작합니다." : "이 휴대폰 등록 뒤에는 소유자 인증만으로 연결합니다.";
  // Until the Cloud PAPER account reports cash, the device-local default must never be shown as the PAPER capital.
  const cloudCashKnown = exchangeCash > 0;
  const allocation = createCashInvestmentEnvelope(cloudCashKnown ? exchangeCash : LOCAL_PAPER_INITIAL_CASH, settings.capitalAllocation.investmentPercent);
  const cashLabel = (value: number): string => cloudCashKnown ? money(value) : "Cloud 연결 후 표시";
  const selectedPreset = allocationPresets.some((item) => item.key === String(settings.capitalAllocation.investmentPercent)) ? String(settings.capitalAllocation.investmentPercent) : "";
  const allocationWidth = `${allocation.investmentPercent}%` as `${number}%`;
  const pendingUsers = operatorUsers.filter((user) => user.status === "PENDING").length;
  const activeUsers = operatorUsers.filter((user) => user.status === "ACTIVE").length;

  return <ScrollView contentContainerStyle={styles.content} testID="settings-screen">
    <ScreenHeader sphere eyebrow="앱 설정" title="설정" description="LOCAL PAPER는 연결 없이 즉시 사용할 수 있습니다. Cloud 기능은 선택 사항입니다." statusLabel="이 기기 준비됨" statusTone="success" />
    {error ? <InlineNotice title="설정 저장 오류" detail={settingsErrorCopy(error)} tone="danger" /> : null}

    <View style={styles.sectionBlock} testID="settings-local-paper"><View style={styles.sectionHeader}><View><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>모의투자 · 이 기기</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>기기 내 PAPER</Text></View><StatusChip label="준비됨" tone="success" /></View><InlineNotice title="연결 없이 관측 가능" detail="Upbit 공개 시세로 LOCAL PAPER 관측·회계·학습 근거를 사용할 수 있습니다. Cloud 연결 정보는 필요하지 않으며, 표시되는 PAPER 자본은 Cloud 계좌 기준입니다." tone="success" testID="settings-local-paper-ready" /></View>

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-paper-connection">
      <OwnerConnectionExperience
        stage={ownerConnectionStage}
        deviceCredentialAvailable={ownerCredentialReady}
        serverAddressKnown={Boolean(canonicalEndpoint || settings.paperEndpoint)}
        busy={busy}
        detail={connection.status === "READY" ? undefined : cloudConnectionDetail}
        onAuthenticateOwner={() => { void requestPaperConnection(); }}
        onRecoverWithPairing={() => { void requestRecoveryPairing(); }}
      />
      {canonicalEndpoint ? <Text style={[styles.hint, { color: theme.colors.textMuted }]} testID="settings-paper-endpoint">이 릴리스의 안전한 PAPER 서버를 사용합니다.</Text> : <NusaTextField autoCapitalize="none" autoCorrect={false} editable={!busy} keyboardType="url" label="PAPER 서버 주소" value={endpointDraft} onChangeText={setEndpointDraft} placeholder="https://..." returnKeyType="done" testID="settings-paper-endpoint" />}
      {!ownerCredentialReady ? <View style={styles.compatibilityBlock} testID="settings-owner-device-enrollment"><Text style={[styles.hint, { color: theme.colors.textMuted }]}>최초 연결에서는 소유자 확인 후 이 휴대폰을 등록합니다. 확인 정보는 저장하지 않습니다.</Text><NusaTextField autoCapitalize="none" autoCorrect={false} editable={!busy && pairing == null} label="소유자 비밀번호" value={ownerPassword} onChangeText={setOwnerPassword} placeholder="최초 기기 승인" secureTextEntry testID="settings-owner-password" /><NusaButton disabled={busy || pairing != null || !ownerPassword} label={ownerDeviceBusy ? "등록 중..." : "소유자 확인 및 이 휴대폰 등록"} onPress={() => void enrollThisPhone()} tone="primary" testID="settings-owner-device-enroll" /></View> : null}
      {ownerAuthenticationFallback && ownerCredentialReady ? <InlineNotice title="기기 확인을 완료하지 못했습니다" detail="취소하거나 인증에 실패해 PAPER 변경 권한은 발급되지 않았습니다. 다시 시도하거나 필요할 때만 복구 옵션을 여세요." tone="warning" testID="settings-owner-auth-failed" /> : null}
      <NusaButton disabled={busy} label={showRecoveryOptions ? "복구 옵션 닫기" : "복구 옵션"} onPress={() => setShowRecoveryOptions((value) => !value)} tone="neutral" testID="settings-paper-recovery-toggle" />
      {showRecoveryOptions ? <View style={styles.compatibilityBlock} testID="settings-paper-recovery-options">
        <Text style={[styles.hint, { color: theme.colors.textMuted }]}>기존 승인 기기를 사용할 수 없을 때만 복구 경로를 사용합니다. 일반 PAPER 연결은 이 정보를 요구하지 않습니다.</Text>
        {pairing != null ? <InlineNotice title="6자리 코드 승인 대기" detail={`기존 소유자 기기에서 다음 코드를 확인하세요: ${pairing.verificationCode}`} tone="warning" testID="settings-paper-pairing-status" /> : <NusaButton disabled={busy || pairing != null} label="6자리 코드로 복구 연결" onPress={() => void requestRecoveryPairing()} tone="neutral" testID="settings-paper-legacy-pairing" />}
        <NusaTextField autoCapitalize="none" autoCorrect={false} editable={!busy && pairing == null} label="1회용 복구 키" value={tokenDraft} onChangeText={setTokenDraft} placeholder="기존 복구 키가 있는 경우" returnKeyType="done" secureTextEntry testID="settings-paper-token" />
        <NusaButton disabled={busy || pairing != null || !tokenDraft.trim()} label={connecting ? "검증 중..." : "복구 키로 연결"} onPress={() => void testConnection()} tone="neutral" testID="settings-paper-legacy-connect" />
      </View> : null}
      {connection.status === "READY" ? <NusaButton disabled={busy} label="연결 해제" onPress={disconnect} tone="neutral" testID="settings-paper-disconnect" /> : null}
    </View>

    {connection.status === "READY" ? <><View style={[styles.divider, { backgroundColor: theme.colors.border }]} /><View style={styles.sectionBlock} testID="settings-owner-password-change"><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>소유자 · 보안</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>비밀번호 변경</Text><Text style={[styles.hint, { color: theme.colors.textMuted }]}>현재 비밀번호를 다시 확인해야 변경할 수 있습니다.</Text><NusaTextField secureTextEntry autoCorrect={false} editable={!ownerPasswordChangeBusy} label="현재 비밀번호" value={currentOwnerPassword} onChangeText={setCurrentOwnerPassword} testID="settings-owner-current-password" /><NusaTextField secureTextEntry autoCorrect={false} editable={!ownerPasswordChangeBusy} label="새 비밀번호" value={newOwnerPassword} onChangeText={setNewOwnerPassword} testID="settings-owner-new-password" /><NusaButton disabled={ownerPasswordChangeBusy || !currentOwnerPassword || !newOwnerPassword} label={ownerPasswordChangeBusy ? "변경 중..." : "비밀번호 변경"} onPress={() => void changeOwnerPassword()} testID="settings-owner-password-change-submit" />{ownerPasswordChangeMessage ? <Text style={[styles.hint, { color: theme.colors.textMuted }]}>{ownerPasswordChangeMessage}</Text> : null}</View></> : null}

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <UpbitConnectionPanel />

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-capital-allocation"><View style={styles.sectionHeader}><View><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>PAPER · 자본</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>현금 투자 비중</Text></View><Text style={[styles.allocationPercent, { color: theme.colors.primary }]}>{allocation.investmentPercent}%</Text></View><Text style={[styles.hint, { color: theme.colors.textMuted }]}>LOCAL PAPER 가상 현금 중 신규 매수에 사용할 최대 비중입니다. Cloud 계좌가 연결된 경우에는 해당 PAPER 현금을 사용합니다.</Text><View style={[styles.allocationTrack, { backgroundColor: theme.colors.border }]}><View style={[styles.allocationFill, { width: allocationWidth, backgroundColor: theme.colors.primary }]} /></View><View style={styles.allocationAmounts}><View><Text style={[styles.amountLabel, { color: theme.colors.textMuted }]}>투자 가능 금액</Text><Text style={[styles.amountValue, { color: theme.colors.text }]}>{cashLabel(allocation.investableCash)}</Text></View><View style={styles.amountRight}><Text style={[styles.amountLabel, { color: theme.colors.textMuted }]}>보호 현금</Text><Text style={[styles.amountValue, { color: theme.colors.text }]}>{cashLabel(allocation.reservedCash)}</Text></View></View><SegmentedControl disabled={busy} items={allocationPresets} selectedKey={selectedPreset} onChange={(key) => { setInvestmentPercentDraft(key); void saveInvestmentPercent(key); }} testID="settings-investment-allocation-presets" /><NusaTextField autoCorrect={false} editable={!busy} keyboardType="decimal-pad" label="직접 입력 (%)" value={investmentPercentDraft} onChangeText={setInvestmentPercentDraft} placeholder="0 - 100" returnKeyType="done" testID="settings-investment-percent" /><NusaButton disabled={busy} label={saving ? "저장 중..." : "투자 비중 저장"} onPress={() => void saveInvestmentPercent()} testID="settings-investment-percent-save" /><Text style={[styles.hint, { color: theme.colors.textMuted }]}>0%는 신규 매수를 막고 전액을 보호합니다. 매도·청산에는 이 한도를 적용하지 않습니다.</Text></View>

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

    <Pressable
      accessibilityLabel={advancedOpen ? "고급 설정 접기" : "고급 설정 펼치기"}
      accessibilityRole="button"
      accessibilityState={{ expanded: advancedOpen }}
      onPress={() => setAdvancedOpen((open) => !open)}
      style={({ pressed }) => [styles.advancedToggle, { borderColor: theme.colors.border, opacity: pressed ? 0.7 : 1 }]}
      testID="settings-advanced-toggle"
    >
      <View style={styles.advancedToggleCopy}>
        <Text style={[styles.advancedToggleTitle, { color: theme.colors.text }]}>고급 설정</Text>
        <Text style={[styles.hint, { color: theme.colors.textMuted }]}>텔레메트리 · 안전 상태 · 기기 정보 · 사용자 관리</Text>
      </View>
      <Text style={[styles.advancedChevron, { color: theme.colors.textMuted }]}>{advancedOpen ? "접기" : "펼치기"}</Text>
    </Pressable>
    {advancedOpen ? <>
    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-usage-telemetry"><View style={styles.sectionHeader}><View><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>고급 · 개인정보</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>사용성 텔레메트리</Text></View><StatusChip label={settings.usageTelemetry.enabled ? "켜짐" : "꺼짐"} tone={settings.usageTelemetry.enabled ? "info" : "neutral"} /></View><Text style={[styles.hint, { color: theme.colors.textMuted }]}>선택 사항이며 기본값은 꺼짐입니다. 명시적으로 켠 경우에만 기존 텔레메트리 클라이언트가 이 설정값을 사용할 수 있습니다. 이 설정을 켠 것만으로 수집이 활성화됐다고 간주하지 않습니다.</Text><SegmentedControl disabled={busy} items={telemetryItems} selectedKey={settings.usageTelemetry.enabled ? "ON" : "OFF"} onChange={(key) => updateUsageTelemetry(key as "OFF" | "ON")} testID="settings-usage-telemetry-control" /></View>

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-safety"><View style={styles.sectionHeader}><View><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>고급 · 안전</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>안전 상태</Text></View><StatusChip label="PAPER 전용" tone="info" /></View><NusaCard><DataRow label="기본 운영 모드" value="LOCAL PAPER" emphasis /><DataRow label="Cloud 연결" value="선택" /><DataRow label="LIVE 주문" value="금지" /><DataRow label="Production mutation" value="금지" /><Text style={[styles.hint, { color: theme.colors.textMuted }]}>LOCAL PAPER는 연결 없이 동작하며 LIVE·출금·이체 권한은 이 화면에서 활성화할 수 없습니다.</Text></NusaCard></View>

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-mode"><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>고급 · 기기</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>로컬과 개인 모드 관리</Text><NusaCard testID="settings-about"><DataRow label="클라이언트" value="NUSA Mobile 0.1.0" /><DataRow label="빌드 소스" value={String(BUILD_SOURCE_SHA) === "unprepared" ? "개발 빌드" : String(BUILD_SOURCE_SHA).slice(0, 12)} /><DataRow label="시작 지연" value={startupTimingSummary()} /><DataRow label="용도" value="LOCAL PAPER / Read Only" /></NusaCard><View style={styles.row} testID="settings-reset"><ConfirmAction label={busy ? "작업 중..." : "설정 초기화"} question="설정을 초기화할까요?" detail="이 앱의 설정이 처음 값으로 돌아가고 서버 연결이 끊어집니다. 되돌릴 수 없으니 필요하면 다시 설정하고 연결해야 합니다." confirmLabel="초기화" disabled={busy} onConfirm={resetSettings} testID="settings-reset-button" /></View>{onSignOut ? <View testID="settings-session"><NusaButton disabled={busy} label="개인 모드 종료" onPress={signOutLocal} tone="neutral" testID="settings-sign-out" /></View> : null}</View>

    <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
    <View style={styles.sectionBlock} testID="settings-operator-users"><View style={styles.sectionHeader}><View><Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>고급 · 사용자 접근</Text><Text style={[styles.sectionTitle, { color: theme.colors.text }]}>운영자 사용자 승인</Text></View><StatusChip label="서버 전용" tone="neutral" /></View><Text style={[styles.hint, { color: theme.colors.textMuted }]}>이 기능만 Cloud 연결이 필요합니다. LOCAL PAPER 거래와는 무관합니다.</Text><NusaTextField autoCapitalize="none" autoCorrect={false} editable={!busy} label="운영자 토큰" value={operatorToken} onChangeText={setOperatorToken} placeholder="메모리에만 유지" secureTextEntry testID="operator-user-token" /><View style={styles.row}><NusaButton disabled={busy} label={operatorBusy ? "불러오는 중..." : "사용자 목록 불러오기"} onPress={() => void refreshOperatorUsers()} testID="operator-user-refresh" /><NusaButton disabled={busy && !operatorToken} label="토큰 지우기" tone="neutral" onPress={() => { setOperatorToken(""); setOperatorUsers([]); setOperatorError(null); }} /></View>{operatorError ? <InlineNotice title="사용자 관리 오류" detail={operatorError} tone="danger" testID="operator-user-error" /> : null}{operatorUsers.length > 0 ? <><DataRow label="전체 사용자" value={String(operatorUsers.length)} emphasis /><DataRow label="승인 대기" value={String(pendingUsers)} /><DataRow label="활성" value={String(activeUsers)} />{operatorUsers.map((user) => <NusaCard key={user.id} testID={`operator-user-${user.id}`}><View style={styles.sectionHeader}><View><Text style={[styles.userName, { color: theme.colors.text }]}>{user.displayName || user.email}</Text><Text style={[styles.hint, { color: theme.colors.textMuted }]}>{user.email} · {user.role}</Text></View><StatusChip label={user.status} tone={user.status === "ACTIVE" ? "success" : user.status === "PENDING" ? "warning" : "danger"} /></View>{user.lastSeenAt ? <Text style={[styles.hint, { color: theme.colors.textMuted }]}>최근 활동: {new Date(user.lastSeenAt).toLocaleString("ko-KR")}</Text> : null}{user.role !== "OWNER" ? <View style={styles.row}>{actionFor(user).map((action) => action === "REJECT" || action === "SUSPEND" ? <ConfirmAction key={action} disabled={busy} label={actionLabel[action]} question={`${user.displayName || user.email} 사용자를 ${actionLabel[action]}할까요?`} detail="서버의 사용자 상태가 바로 바뀝니다." confirmLabel={actionLabel[action]} onConfirm={() => void applyOperatorAction(user, action)} testID={`operator-user-${user.id}-${action.toLowerCase()}`} /> : <NusaButton key={action} disabled={busy} label={actionLabel[action]} onPress={() => void applyOperatorAction(user, action)} tone="primary" testID={`operator-user-${user.id}-${action.toLowerCase()}`} />)}</View> : null}</NusaCard>)}</> : null}</View>
    </> : null}
  </ScrollView>;
}

const styles = StyleSheet.create({ advancedToggle: { minHeight: 64, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12 }, advancedToggleCopy: { flex: 1, minWidth: 0, gap: 3 }, advancedToggleTitle: { fontSize: 16, lineHeight: 22, fontWeight: "500" }, advancedChevron: { fontSize: 13, lineHeight: 18, fontWeight: "600" }, content: { paddingHorizontal: 20, paddingTop: 20, gap: 18, paddingBottom: 40, width: "100%", maxWidth: 820, alignSelf: "center" }, state: { flex: 1, justifyContent: "center", padding: 20, gap: 14 }, title: { fontSize: 18, fontWeight: "700" }, sectionBlock: { gap: 12 }, compatibilityBlock: { gap: 10, paddingTop: 8 }, connectionSteps: { gap: 0 }, connectionStep: { minHeight: 64, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 10 }, connectionIndex: { width: 30, height: 30, borderRadius: 999, borderWidth: 1, alignItems: "center", justifyContent: "center" }, connectionIndexText: { fontSize: readableFont(11), fontWeight: "600" }, connectionCopy: { flex: 1, minWidth: 0, gap: 2 }, connectionTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600" }, connectionDetail: { fontSize: readableFont(11), lineHeight: 17 }, connectionError: { marginTop: 3, fontSize: readableFont(11), lineHeight: 17, fontWeight: "700" }, sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }, eyebrow: { fontSize: labelFont(11), lineHeight: 16, fontWeight: "500", letterSpacing: 0.1 }, sectionTitle: { marginTop: 4, fontSize: 21, lineHeight: 27, fontWeight: "500", letterSpacing: -0.5 }, hint: { fontSize: 13, lineHeight: 20 }, userName: { fontSize: 15, lineHeight: 21, fontWeight: "700" }, row: { flexDirection: "row", gap: 10, flexWrap: "wrap" }, settingRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 }, divider: { height: StyleSheet.hairlineWidth }, allocationPercent: { fontSize: 22, lineHeight: 28, fontWeight: "500", fontVariant: ["tabular-nums"] }, allocationTrack: { height: 8, borderRadius: 999, overflow: "hidden" }, allocationFill: { height: "100%", borderRadius: 999 }, allocationAmounts: { flexDirection: "row", justifyContent: "space-between", gap: 18 }, amountRight: { alignItems: "flex-end" }, amountLabel: { fontSize: readableFont(11), lineHeight: 17, fontWeight: "700" }, amountValue: { marginTop: 3, fontSize: 18, lineHeight: 24, fontWeight: "500", fontVariant: ["tabular-nums"] } });
