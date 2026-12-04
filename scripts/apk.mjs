// 一键出 APK：先检查工具链，缺什么就直说，别让 gradle 报一堆天书
// 用法: npm run apk              生成 debug APK（可直接装手机）
//       npm run apk -- release   生成 release（走 android/keystore.properties 的签名）
//
// 工具链可以直接放在 .workbuddy/toolchain/ 下（便携版，不动系统）：
//   jdk/  sdk/  gradle-home/gradle-8.14.3/  gradle-cache/  mirror.init.gradle
// 找不到就退回系统里的 JAVA_HOME / ANDROID_HOME / gradlew。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const mode = process.argv[2] === 'release' ? 'release' : 'debug';
const root = process.cwd();
const androidDir = path.join(root, 'android');
const toolchain = path.join(root, '.workbuddy/toolchain');
const win = process.platform === 'win32';

if (!fs.existsSync(path.join(androidDir, 'gradlew.bat'))) {
  console.error('✗ 找不到 android/gradlew.bat，先在项目根目录跑 npx cap add android');
  process.exit(1);
}

const env = { ...process.env };
const notes = [];

/* ---------- 1. JDK 17+ ---------- */
const localJdk = path.join(toolchain, 'jdk');
if (fs.existsSync(localJdk)) {
  env.JAVA_HOME = localJdk;
  notes.push(`JDK   ${localJdk}`);
}

const javaExe = path.join(env.JAVA_HOME || '', 'bin', win ? 'java.exe' : 'java');
const javaProbe = env.JAVA_HOME
  ? spawnSync(javaExe, ['-version'], { encoding: 'utf8' })
  : spawnSync('java', ['-version'], { encoding: 'utf8' });

const javaVersion = (() => {
  if (javaProbe.status !== 0) return null;
  const m = `${javaProbe.stderr || ''}${javaProbe.stdout || ''}`.match(/version "?(\d+)/);
  return m ? Number(m[1]) : -1;
})();

if (!javaVersion || javaVersion < 17) {
  console.error(
    [
      '',
      '✗ 没有可用的 JDK 17+（Android Gradle Plugin 8 的硬要求）。',
      '',
      '  两种装法，任选一种：',
      '    1) 装 Android Studio（自带 JDK + SDK，最省事）',
      '       https://developer.android.com/studio',
      '    2) 只装命令行工具：winget install --id EclipseAdoptium.Temurin.21.JDK -e',
      '',
      javaVersion ? `  当前检测到 JDK ${javaVersion}` : '  当前 java 命令不可用',
      '',
    ].join('\n'),
  );
  process.exit(1);
}
notes.unshift(`Java  ${javaVersion}`);

/* ---------- 2. Android SDK ---------- */
const localSdk = path.join(toolchain, 'sdk');
let sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
if (!sdk && fs.existsSync(path.join(localSdk, 'platforms'))) sdk = localSdk;
if (!sdk) {
  const localProps = path.join(androidDir, 'local.properties');
  if (fs.existsSync(localProps)) {
    const line = fs
      .readFileSync(localProps, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.trim().startsWith('sdk.dir='));
    if (line) sdk = line.trim().slice('sdk.dir='.length).replace(/\\\\/g, '\\').replace(/\\:/g, ':').trim();
  }
}

if (!sdk || !fs.existsSync(sdk)) {
  console.error(
    [
      '',
      '✗ 没找到 Android SDK。',
      '',
      '  装好 Android Studio 后打开一次 android/ 目录，它会自动写好 local.properties；',
      '  或手动建 android/local.properties：',
      '    sdk.dir=C\\:\\\\Users\\\\你的用户名\\\\AppData\\\\Local\\\\Android\\\\Sdk',
      '',
    ].join('\n'),
  );
  process.exit(1);
}
env.ANDROID_HOME = sdk;
env.ANDROID_SDK_ROOT = sdk;
notes.push(`SDK   ${sdk}`);

/* ---------- 3. Gradle 与缓存 ---------- */
const localGradle = path.join(toolchain, 'gradle-home/gradle-8.14.3/bin', win ? 'gradle.bat' : 'gradle');
const localCache = path.join(toolchain, 'gradle-cache');
const useLocalGradle = fs.existsSync(localGradle);
const gradleCmd = useLocalGradle ? localGradle : path.join(androidDir, win ? 'gradlew.bat' : 'gradlew');
const args = [];
if (useLocalGradle && fs.existsSync(localCache)) {
  env.GRADLE_USER_HOME = localCache;
  args.push('--no-daemon');
}

// 本机连不上 maven.google.com 时用镜像脚本；正常网络下不加也行
const mirror = path.join(toolchain, 'mirror.init.gradle');
if (useLocalGradle && fs.existsSync(mirror)) args.push('-I', mirror);

/* ---------- 4. 构建 ---------- */
const task = mode === 'release' ? 'assembleRelease' : 'assembleDebug';
notes.push(`Task  ${task}`);
console.log(notes.map((n) => `✓ ${n}`).join('\n'));
console.log('');

const build = spawnSync(gradleCmd, [...args, task], {
  cwd: androidDir,
  stdio: 'inherit',
  env,
  shell: win,
});

if (build.status !== 0) {
  console.error('\n✗ 构建失败，看上面的报错。常见原因：SDK 缺 platforms;android-36 或 build-tools;36.0.0，');
  console.error('  或者 release 签名配置（android/keystore.properties）不对。');
  process.exit(build.status || 1);
}

/* ---------- 5. 结果 ---------- */
const out = path.join(androidDir, 'app/build/outputs/apk', mode);
if (fs.existsSync(out)) {
  const apks = fs.readdirSync(out).filter((x) => x.endsWith('.apk'));
  if (apks.length) {
    console.log('\n✓ 产物：');
    for (const f of apks) {
      const p = path.join(out, f);
      console.log(`  ${p}  ${(fs.statSync(p).size / 1024 / 1024).toFixed(1)} MB`);
    }
    console.log('\n装到手机：adb install -r "<上面的 apk>"');
    console.log('也可以直接拷进手机点开安装（首次需允许「安装未知来源应用」）。');
  }
}
