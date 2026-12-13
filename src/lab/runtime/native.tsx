/**
 * Native-only Expo packages in the phone emulator, so apps that use them run instead of stopping on "isn't available":
 *   expo-device         the emulated phone (an iPhone 15 on iOS 17)
 *   expo-application    the app as Expo Go runs it
 *   expo-symbols        SF Symbols: drawn with the same glyphs as @expo/vector-icons (or the `fallback` given)
 *   react-native-webview  an iframe: { uri } or { html } sources, onLoad, and window.ReactNativeWebView.postMessage
 *                       → onMessage for HTML sources
 */
import { createElement, useEffect, useRef } from 'react';
import { Text, View } from 'react-native-web';
import { glyph } from './packages.tsx';

type AnyProps = Record<string, any>;

/* ------------------------------------------------------------ expo-device */
const DeviceType = { UNKNOWN: 0, PHONE: 1, TABLET: 2, DESKTOP: 3, TV: 4 } as const;
export const DeviceModule = {
  DeviceType,
  isDevice: true,
  brand: 'Apple', manufacturer: 'Apple', modelName: 'iPhone 15', modelId: 'iPhone15,4', designName: null, productName: null,
  deviceYearClass: 2023, totalMemory: 6 * 1024 * 1024 * 1024, supportedCpuArchitectures: ['arm64'],
  osName: 'iOS', osVersion: '17.0', osBuildId: '21A329', osInternalBuildId: '21A329', osBuildFingerprint: null, platformApiLevel: null,
  deviceName: 'Lab iPhone', deviceType: DeviceType.PHONE,
  getDeviceTypeAsync: async () => DeviceType.PHONE,
  getUptimeAsync: async () => Math.round(performance.now()),
  getMaxMemoryAsync: async () => 6 * 1024 * 1024 * 1024,
  isRootedExperimentalAsync: async () => false,
  isSideLoadingEnabledAsync: async () => false,
  getPlatformFeaturesAsync: async () => [],
  hasPlatformFeatureAsync: async () => false,
};

/* ------------------------------------------------------- expo-application */
export const ApplicationModule = {
  applicationId: 'host.exp.Exponent', applicationName: 'Expo Go', nativeApplicationVersion: '2.32.0', nativeBuildVersion: '1',
  getInstallationTimeAsync: async () => new Date(Date.now() - 7 * 24 * 3600 * 1000),
  getLastUpdateTimeAsync: async () => new Date(),
  getIosIdForVendorAsync: async () => '00000000-0000-4000-8000-000000000000',
  getIosApplicationReleaseTypeAsync: async () => 0,
  getIosPushNotificationServiceEnvironmentAsync: async () => null,
  getInstallReferrerAsync: async () => '',
  getAndroidId: () => 'lab-emulator',
};

/* ------------------------------------------------------------ expo-symbols */
/** SF Symbol names → the icon names the glyph table knows ("house.fill" → home, "gearshape" → settings…). */
const SF: Record<string, string> = {
  house: 'home', gearshape: 'settings', gear: 'settings', person: 'person', 'person.2': 'people', 'person.3': 'people', magnifyingglass: 'search',
  bell: 'bell', heart: 'heart', star: 'star', plus: 'plus', minus: 'minus', xmark: 'close', checkmark: 'check', trash: 'trash', pencil: 'edit',
  'square.and.pencil': 'edit', 'chart.bar': 'bar-chart', 'chart.pie': 'pie-chart', 'chart.line.uptrend.xyaxis': 'trending-up', creditcard: 'card',
  banknote: 'wallet', dollarsign: 'wallet', wallet: 'wallet', 'list.bullet': 'list', calendar: 'calendar', clock: 'clock', 'doc.text': 'document',
  doc: 'document', info: 'info', 'info.circle': 'info', questionmark: 'help', 'arrow.left': 'arrow-left', 'arrow.right': 'arrow-right',
  'arrow.up': 'arrow-up', 'arrow.down': 'arrow-down', 'chevron.left': 'chevron-left', 'chevron.right': 'chevron-right', 'chevron.down': 'chevron-down',
  'chevron.up': 'chevron-up', 'chevron.left.forwardslash.chevron.right': 'code', play: 'play', pause: 'pause', stop: 'stop', lock: 'lock',
  envelope: 'mail', phone: 'phone', camera: 'camera', photo: 'image', map: 'map', mappin: 'pin', location: 'location', cart: 'cart', bag: 'cart',
  tag: 'tag', gift: 'gift', flag: 'flag', bookmark: 'bookmark', book: 'book', lightbulb: 'flash', bolt: 'flash', iphone: 'phone',
  'rectangle.portrait.and.arrow.right': 'logout', 'square.and.arrow.up': 'share', 'arrow.clockwise': 'refresh', sun: 'sun', 'sun.max': 'sun',
  moon: 'moon', cloud: 'cloud', eye: 'eye', 'eye.slash': 'eye-off', paperplane: 'send', 'ellipsis': 'ellipsis-horizontal', slider: 'options',
  'line.3.horizontal': 'menu', 'square.grid.2x2': 'grid', trophy: 'trophy', target: 'compass', video: 'play', film: 'play',
};
function sfGlyph(name: string) {
  const base = String(name ?? '').replace(/\.(fill|circle|square|slash)(?=\.|$)/g, '').replace(/\.+$/, '');
  const exact = SF[String(name)] ?? SF[base] ?? SF[base.split('.')[0]];
  return glyph(exact ?? base.split('.')[0]);
}
function SymbolView({ name, tintColor, size = 24, style, fallback, ...rest }: AnyProps) {
  if (fallback) return fallback;
  const n = typeof name === 'object' && name ? name.ios ?? name.android ?? name.web ?? '' : name;
  return createElement(Text, {
    ...rest,
    accessibilityLabel: rest.accessibilityLabel ?? String(n),
    dataSet: { symbol: String(n) },
    style: [{ fontSize: size * 0.82, lineHeight: size, width: size, height: size, textAlign: 'center', color: tintColor ?? '#1c1c1e' }, style],
  }, sfGlyph(String(n)));
}
export const SymbolsModule = { SymbolView };

/* ------------------------------------------------------ react-native-webview */
/** gives an HTML source the bridge a real WebView injects: window.ReactNativeWebView.postMessage */
const BRIDGE = '<script>window.ReactNativeWebView={postMessage:function(d){parent.postMessage({__rnWebView:1,data:String(d)},"*")}};</script>';

function WebView({ source, style, onLoad, onLoadEnd, onLoadStart, onMessage, injectedJavaScript, ...rest }: AnyProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    if (!onMessage) return;
    const listen = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data?.__rnWebView) return;
      onMessage({ nativeEvent: { data: e.data.data, url: source?.uri ?? 'about:srcdoc', title: '' } });
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [onMessage, source?.uri]);
  const html = typeof source?.html === 'string'
    ? `${BRIDGE}${source.html}${injectedJavaScript ? `<script>${String(injectedJavaScript)}</script>` : ''}`
    : undefined;
  const loaded = () => { onLoad?.({ nativeEvent: { url: source?.uri ?? '' } }); onLoadEnd?.({ nativeEvent: { url: source?.uri ?? '' } }); };
  return createElement(View, { ...rest, style: [{ flex: 1, overflow: 'hidden' }, style] },
    createElement('iframe', {
      ref: frame,
      ...(html !== undefined ? { srcDoc: html } : { src: source?.uri ?? 'about:blank' }),
      title: rest.accessibilityLabel ?? 'WebView',
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-presentation',
      allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture',
      allowFullScreen: true,
      onLoad: loaded,
      onLoadStart,
      style: { border: 0, width: '100%', height: '100%', flex: 1 },
    }));
}
export const WebViewModule = { WebView, default: WebView };
