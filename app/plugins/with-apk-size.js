/**
 * Expo 配置插件：精简 Release APK 体积（仅在执行 expo prebuild 时生效，不影响开发模式）。
 * 原理（对应 build.gradle 与 React Native Gradle 插件内置开关）：
 * 1. reactNativeArchitectures = arm64-v8a
 *    只打包 64 位 ARM 原生库（现代安卓手机全部为此架构），去掉 v7a/x86/x86_64 三套重复 .so。
 * 2. expo.useLegacyPackaging = true
 *    将 APK 内原生 .so 库压缩存储（默认为了 mmap 直读不压缩，导致 APK 文件虚胖到 70MB+）。
 * 3. android.enableMinifyInReleaseBuilds / enableShrinkResourcesInReleaseBuilds = true
 *    开启 R8 代码精简与未使用资源剔除。
 */
const { withGradleProperties } = require('@expo/config-plugins');

const GRADLE_PROPS = {
  reactNativeArchitectures: 'arm64-v8a',
  'expo.useLegacyPackaging': 'true',
  'android.enableMinifyInReleaseBuilds': 'true',
  'android.enableShrinkResourcesInReleaseBuilds': 'true',
  'android.enablePngCrunchInReleaseBuilds': 'true',
};

function withApkSize(config) {
  return withGradleProperties(config, (cfg) => {
    const list = cfg.modResults;
    for (const [key, value] of Object.entries(GRADLE_PROPS)) {
      const existing = list.find((p) => p.type === 'property' && p.key === key);
      if (existing) existing.value = value;
      else list.push({ type: 'property', key, value });
    }
    return cfg;
  });
}

module.exports = withApkSize;
