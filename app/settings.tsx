import { CONTACT_EMAIL } from '@/src/privacyText';
import { safety } from '@/src/i18n/safety';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { diagnosticReport } from '@/src/services/diagnostics';
import { Share, Linking, ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { FONT, usePalette, type Palette } from '@/constants/theme';
import { CHEVRON_FORWARD, lang, t } from '@/src/i18n';
import { nickname, randomNickname } from '@/src/nicknames';
import { exportBackup, restoreBackup } from '@/src/services/backup';
import { journalGeneration, MAP_RULES, useMissingPhotos, deleteAllFinds, updateSettings, useFinds, useSettings } from '@/src/services/findsStore';
import { watchQueue } from '@/src/services/shareQueue';
import { pendingShareStatus, retryPendingShares, disableAuto, unshareAll } from '@/src/services/sharing';
import { PrimaryButton } from '@/src/ui/PrimaryButton';
import { ScreenHeader } from '@/src/ui/ScreenHeader';

// License notices for the bundled detector; kept in English like the license texts themselves.
const MODEL_NOTICE =
  'Detector based on YOLOX © Megvii (Apache-2.0). Extra training photos: iNaturalist contributors (CC0 / CC BY / CC BY-SA).';

function Row({
  palette,
  icon,
  label,
  onPress,
  danger,
  right,
}: {
  palette: Palette;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress?: () => void;
  danger?: boolean;
  right?: React.ReactNode;
}) {
  const color = danger ? palette.danger : palette.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Ionicons name={icon} size={22} color={danger ? palette.danger : palette.muted} />
      <Text style={[styles.rowLabel, { color }]}>{label}</Text>
      {right ?? (onPress ? <Ionicons name={CHEVRON_FORWARD} size={18} color={palette.muted} /> : null)}
    </Pressable>
  );
}

const THEMES = [
  { mode: 'light', label: t.themeLight },
  { mode: 'dark', label: t.themeDark },
  { mode: 'system', label: t.themeSystem },
] as const;

export default function SettingsScreen() {
  const router = useRouter();
  const palette = usePalette();
  const settings = useSettings();
  const generation=journalGeneration();
  const [status, setStatus] = useState<{ owner?: string; count: number }>({ count: 0 });
  const pending = status.count;
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(()=>{
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void pendingShareStatus().then(
        value => { if (current === revision) setStatus(value); },
        () => { if (current === revision) setStatus({ count: -1 }); },
      );
    };
    refresh();
    const stop=watchQueue(refresh);
    return ()=>{revision++;stop();};
  },[refreshKey]);
  const showSync=(done:boolean)=>Alert.alert(done?safety.synced:safety.pending);
  const fail=()=>Alert.alert(t.saveError,safety.noOwner);
  const retry = async () => {
    try {
      if (status.owner) {
        const result = await retryPendingShares(status.owner);
        showSync(result.count === 0);
      }
    } catch {
      fail();
    } finally {
      setRefreshKey(key => key + 1);
    }
  };
  const enable=(value:boolean)=>{
    if(!value){void disableAuto().catch(fail);return;}
    Alert.alert(t.rulesTitle,t.rulesBody+'\n\n'+safety.autoNote,[
      {text:t.cancel,style:'cancel'},
      {text:t.rulesEnable,onPress:()=>void updateSettings({mapRules:MAP_RULES,autoPublish:true}).catch(fail)},
    ]);
  };
  const finds = useFinds();
  // The name being picked in the edit sheet; the setting only changes on save.
  const [nickDraft, setNickDraft] = useState<number>();
  const card = [styles.card, { backgroundColor: palette.surface, borderColor: palette.border }];

  const confirmDeleteAll = () => {
    Alert.alert(t.deleteAll, t.deleteAllConfirm, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.delete,
        style: 'destructive',
        onPress: async () => {
          try {
            if (generation!==journalGeneration())throw Error('Expired deletion');
            const done=await unshareAll(finds,true);
            await deleteAllFinds(finds,generation);
            if(!done)showSync(false);
          } catch {fail();}
        },
      },
    ]);
  };

  const [backingUp, setBackingUp] = useState<'export' | 'import'>();

  const missing = useMissingPhotos();
  const ask = (title:string,detail:string,action:string,destructive=false) =>
    new Promise<boolean>(resolve=>Alert.alert(title,detail,[
      {text:t.cancel,style:'cancel',onPress:()=>resolve(false)},
      {text:action,style:destructive?'destructive':'default',onPress:()=>resolve(true)},
    ],{cancelable:true,onDismiss:()=>resolve(false)}));
  const backUp = async () => {
    if(!await ask(t.backupExport,safety.exportNotice,t.backupExport))return;
    setBackingUp('export');
    try {await exportBackup();} catch {Alert.alert(t.shareError);} finally {setBackingUp(undefined);}
  };
  const confirmRestore = async () => {
    setBackingUp('import');
    try {
      const result=await restoreBackup(async ({count,photos,legacy})=>{
        if(!await ask(t.backupImport,`${legacy?safety.legacy+'\n':''}${safety.restore}\n📔 ${count}　📷 ${photos}`,t.backupImport,true))return false;
        return count>0 || await ask(t.backupImport,safety.empty,t.backupImport,true);
      });
      if(result==='restored')Alert.alert(t.backupRestored);
    } catch {Alert.alert(t.backupFailed);} finally {setBackingUp(undefined);}
  };

  const confirmRemoveShares = () => {
    Alert.alert(t.deleteMyShares, t.deleteMySharesConfirm+'\n'+safety.autoNote, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.unshare,
        style: 'destructive',
        onPress: () => unshareAll(finds).then(showSync,fail),
      },
    ]);
  };

  return (
    <View style={styles.flex}>
      <ScreenHeader title={t.settings} />
      <ScrollView contentContainerStyle={styles.content}>
        {missing.length>0 && <Text style={{color:palette.danger}}>{safety.missing}</Text>}
        <Text style={{color:palette.text}}>{safety.account}</Text>
        <View style={card}>
          <View style={styles.row}>
            <Ionicons name="location-outline" size={22} color={palette.muted} />
            <View style={styles.flex}>
              <Text style={[styles.rowLabel, { color: palette.text }]}>{t.saveLocation}</Text>
              <Text style={[styles.rowHint, { color: palette.muted }]}>{t.saveLocationBody}</Text>
            </View>
            <Switch
              value={settings.saveLocation}
              onValueChange={(value) => updateSettings({ saveLocation: value, ...(!value?{autoPublish:false}:{}) }).then(()=>value?undefined:disableAuto()).catch(fail)}
              trackColor={{ true: palette.primary, false: palette.border }}
              thumbColor={palette.surface}
              accessibilityLabel={t.saveLocation}
            />
          </View>
        </View>

        <View style={card}>
          <Row
            palette={palette}
            icon="happy-outline"
            label={t.nicknameLabel}
            onPress={() => setNickDraft(settings.nickname >= 0 ? settings.nickname : randomNickname())}
            right={
              <View style={styles.nick}>
                <Text style={[styles.rowHint, { color: palette.text }]} numberOfLines={1}>
                  {nickname(settings.nickname, lang)}
                </Text>
                <Text style={[styles.edit, { color: palette.primary }]}>{t.nicknameEdit}</Text>
              </View>
            }
          />
        </View>
        <Modal visible={nickDraft !== undefined} transparent animationType="fade" onRequestClose={() => setNickDraft(undefined)} statusBarTranslucent>
          <View style={styles.backdrop}>
            <View style={[styles.sheet, { backgroundColor: palette.surface }]}>
              <Text style={[styles.sheetKicker, { color: palette.muted }]}>{t.nicknameLabel}</Text>
              <Text style={[styles.sheetName, { color: palette.text }]}>{nickname(nickDraft, lang)}</Text>
              <Pressable
                onPress={() => setNickDraft(randomNickname())}
                accessibilityRole="button"
                style={({ pressed }) => [styles.dice, { backgroundColor: palette.surfaceAlt, opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="dice-outline" size={20} color={palette.primary} />
                <Text style={[styles.edit, { color: palette.primary }]}>{t.nicknameReroll}</Text>
              </Pressable>
              <View style={styles.sheetButtons}>
                <PrimaryButton
                  label={t.nicknameSave}
                  onPress={() => {
                    if (nickDraft !== undefined) updateSettings({ nickname: nickDraft }).catch(fail);
                    setNickDraft(undefined);
                  }}
                />
                <PrimaryButton variant="secondary" label={t.cancel} onPress={() => setNickDraft(undefined)} />
              </View>
            </View>
          </View>
        </Modal>

        <View style={[card, styles.themeCard]}>
          <View style={styles.themeHead}>
            <Ionicons name="contrast-outline" size={22} color={palette.muted} />
            <Text style={[styles.rowLabel, { color: palette.text }]}>{t.themeTitle}</Text>
          </View>
          <View style={[styles.segment, { backgroundColor: palette.surfaceAlt }]} accessibilityRole="radiogroup">
            {THEMES.map(({ mode, label }) => {
              const selected = settings.theme === mode;
              return (
                <Pressable
                  key={mode}
                  onPress={() => updateSettings({ theme: mode }).catch(fail)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  style={[styles.segItem, selected && { backgroundColor: palette.surface }]}
                >
                  <Text style={[styles.segText, { color: selected ? palette.text : palette.muted }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={card}>
          <Row palette={palette} icon="help-circle-outline" label={t.howItWorks} onPress={() => router.push('/onboarding')} />
          <View style={[styles.divider, { backgroundColor: palette.border }]} />
          <Row palette={palette} icon="shield-checkmark-outline" label={t.privacy} onPress={() => router.push('/privacy')} />
        </View>

        <View style={card}>
          <Row
            palette={palette}
            icon="cloud-upload-outline"
            label={t.backupExport}
            onPress={backingUp ? undefined : backUp}
            right={backingUp === 'export' ? <ActivityIndicator color={palette.primary} /> : undefined}
          />
          <View style={[styles.divider, { backgroundColor: palette.border }]} />
          <Row
            palette={palette}
            icon="cloud-download-outline"
            label={t.backupImport}
            onPress={backingUp ? undefined : confirmRestore}
            right={backingUp === 'import' ? <ActivityIndicator color={palette.primary} /> : undefined}
          />
        </View>

        <View style={card}>
          <Row palette={palette} icon="earth-outline" label={safety.manage} onPress={()=>router.push('/map')} />
          <Text style={[styles.rowHint,{color:palette.muted,paddingHorizontal:16}]}>{safety.autoNote}</Text>
          <Row palette={palette} icon="location-outline" label={safety.auto}
            right={<Switch accessibilityLabel={safety.auto} disabled={!settings.saveLocation}
              value={settings.mapRules===MAP_RULES&&!!settings.autoPublish} onValueChange={enable}/>}/>
          <Row palette={palette} icon="remove-circle-outline" label={t.deleteMyShares} onPress={confirmRemoveShares} danger />
          {pending!==0&&<>
            <Text accessibilityRole="alert" style={{color:palette.text,paddingHorizontal:16}}>{pending<0?safety.error:pending+' · '+safety.pending}</Text>
            <Row palette={palette} icon="refresh" label={safety.retry} onPress={()=>void retry()}/>
          </>}
          <Text style={[styles.rowHint,{color:palette.muted,padding:16}]}>{safety.account}</Text>
          <Row palette={palette} icon="document-text-outline" label={safety.diagnostics}
            onPress={()=>void Share.share({message:diagnosticReport(Constants.expoConfig?.version??'')}).catch(()=>Alert.alert(t.shareError))}/>
          <Row palette={palette} icon="mail-outline" label={CONTACT_EMAIL}
            onPress={()=>void Linking.openURL('mailto:'+CONTACT_EMAIL).catch(()=>Alert.alert(CONTACT_EMAIL))}/>
          {finds.length>0&&<Row palette={palette} icon="trash-outline" label={t.deleteAll} onPress={confirmDeleteAll} danger />}
        </View>

        <Text style={[styles.version, { color: palette.muted }]}>
          {t.appName} · {t.version} {Constants.expoConfig?.version ?? ''}
        </Text>
        <Text style={[styles.credit, { color: palette.muted }]}>{t.modelCredit}</Text>
        <Text style={[styles.credit, { color: palette.muted }]}>{MODEL_NOTICE}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, gap: 16 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, minHeight: 56, paddingVertical: 12 },
  rowLabel: { fontFamily: FONT.medium, flex: 1, fontSize: 16 },
  rowHint: { fontFamily: FONT.body, fontSize: 13, marginTop: 2 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 52 },
  themeCard: { padding: 16, gap: 12 },
  nick: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  edit: { fontFamily: FONT.cute, fontSize: 14 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 32 },
  sheet: { width: '100%', maxWidth: 340, borderRadius: 28, padding: 24, alignItems: 'center', gap: 12 },
  sheetKicker: { fontFamily: FONT.medium, fontSize: 14 },
  sheetName: { fontFamily: FONT.cute, fontSize: 24, textAlign: 'center' },
  dice: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingHorizontal: 16, minHeight: 44 },
  sheetButtons: { alignSelf: 'stretch', gap: 8, marginTop: 4 },
  themeHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  segment: { flexDirection: 'row', borderRadius: 14, padding: 4 },
  segItem: { flex: 1, minHeight: 40, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  segText: { fontSize: 15, fontFamily: FONT.cute },
  version: { fontFamily: FONT.body, textAlign: 'center', fontSize: 13, marginTop: 8 },
  credit: { fontFamily: FONT.body, textAlign: 'center', fontSize: 11, lineHeight: 16, paddingHorizontal: 12 },
});
