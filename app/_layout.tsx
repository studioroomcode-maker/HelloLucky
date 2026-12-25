import { useEffect, useState } from 'react';
import { Stack, useRouter, type ErrorBoundaryProps } from 'expo-router';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';

import { BRAND_FONT, useIsDark, usePalette } from '@/constants/theme';
import { loadStore, useRecovery, useStoreLoaded } from '@/src/services/findsStore';
import { retryDeliveries, retryShareQueue } from '@/src/services/sharing';
import { diagnose, watchFatal } from '@/src/services/diagnostics';
import { AppState, Button, Text, View } from 'react-native';
import { safety } from '@/src/i18n/safety';
import { expireBackups } from '@/src/services/backup';
import { useJourneyTaps } from '@/src/services/notifications';
import { TitleScreen } from '@/src/ui/TitleScreen';

SplashScreen.preventAutoHideAsync().catch(() => {});

// In release, React Native reports an uncaught JS error through a native call that aborts the app (SIGABRT on the
// TurboModule queue; this is what App Review saw on iPhone 17 Pro Max / iOS 27). Log it and keep running instead.
if (!__DEV__) {
  ErrorUtils.setGlobalHandler((_error,fatal) => diagnose(fatal?'runtime':'render','unexpected'));
}

export function ErrorBoundary({retry}:ErrorBoundaryProps){
  const router=useRouter();
  useEffect(()=>{
    diagnose('render','unexpected');
    void SplashScreen.hideAsync().catch(()=>{});
  },[]);
  return <View style={{flex:1,justifyContent:'center',padding:24,backgroundColor:'#fff'}}>
    <Text accessibilityRole="alert" style={{color:'#16211A'}}>{safety.error}</Text>
    <Button title={safety.retry} onPress={()=>void retry()}/>
    <Button title={safety.home} onPress={()=>{void retry().then(()=>router.replace('/')).catch(()=>{});}}/>
  </View>;
}

export default function RootLayout() {
  const [failed,setFailed]=useState(false);
  useEffect(()=>watchFatal(()=>{setFailed(true);void SplashScreen.hideAsync().catch(()=>{});}),[]);
  const loaded = useStoreLoaded();
  const recovery = useRecovery();
  useEffect(()=>{ if (recovery) SplashScreen.hideAsync().catch(()=>{}); },[recovery]);
  const palette = usePalette();
  const isDark = useIsDark();
  const [showTitle, setShowTitle] = useState(true);
  // A failed font load still renders (fontError): text falls back to the system face.
  const [fontsLoaded, fontError] = useFonts({
    [BRAND_FONT.body]: require('@/assets/fonts/SDGothicNeoRound-dRg.ttf'),
    [BRAND_FONT.medium]: require('@/assets/fonts/SDGothicNeoRound-eMd.ttf'),
    [BRAND_FONT.cute]: require('@/assets/fonts/SDGothicNeoRound-hEb.ttf'),
  });

  const ready = loaded && (fontsLoaded || !!fontError);
  useJourneyTaps(ready && !recovery);

  useEffect(() => {
    // The native splash stays up until the title art is on screen (TitleScreen.onShown).
    expireBackups();
    void loadStore();
  }, []);

  useEffect(()=>{
    if(!ready||recovery)return;
    const sync=()=>{ if(AppState.currentState==='active'){void retryShareQueue(false).catch(()=>{});void retryDeliveries().catch(()=>{});} };
    sync();
    const sub=AppState.addEventListener('change',sync);
    const timer=setInterval(sync,30000);
    return ()=>{clearInterval(timer);sub.remove();};
  },[ready,recovery]);

  if(failed)return <View style={{flex:1,padding:28,justifyContent:'center',backgroundColor:palette.background}}>
    <Text accessibilityRole="alert" style={{color:palette.text}}>{safety.error}</Text>
    <Button title={safety.retry} onPress={()=>setFailed(false)}/>
  </View>;
  if (!ready) return null;
  if (recovery) return <View style={{flex:1,padding:28,justifyContent:'center',backgroundColor:palette.background}}>
    <Text accessibilityRole="alert" style={{color:palette.text}}>{safety.recovery}</Text>
    <Button title={safety.retry} onPress={()=>void loadStore()} />
  </View>;

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: palette.background },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="onboarding" options={{ gestureEnabled: false }} />
        <Stack.Screen name="scan" options={{ animation: 'fade', contentStyle: { backgroundColor: '#000' } }} />
        <Stack.Screen name="find/[id]" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="privacy" />
        {/* Tab bar screens (src/ui/TabBar.tsx): the bar stays still, so they switch without a slide. */}
        <Stack.Screen name="map" options={{ animation: 'none' }} />
        <Stack.Screen name="badges" options={{ animation: 'none' }} />
        <Stack.Screen name="letters" options={{ animation: 'none' }} />
        <Stack.Screen name="wide" options={{ animation: 'fade', contentStyle: { backgroundColor: '#000' } }} />
        <Stack.Screen name="journey/[chain]" />
        <Stack.Screen name="passport" />
      </Stack>
      {showTitle ? (
        <TitleScreen onShown={() => SplashScreen.hideAsync().catch(() => {})} onDone={() => setShowTitle(false)} />
      ) : null}
    </>
  );
}
