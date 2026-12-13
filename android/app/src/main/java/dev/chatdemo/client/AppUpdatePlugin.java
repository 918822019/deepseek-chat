package dev.chatdemo.client;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONException;

@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String UPDATE_PREFS = "AppUpdatePrefs";
    private static final String KEY_OTA_VERSION = "ota_version";
    private static final String KEY_OTA_MIN_NATIVE = "ota_min_native";
    private static final String KEY_PENDING_BOOTS = "pending_boots";
    private static final String KEY_ROLLED_BACK = "rolled_back";

    private static final long MAX_OTA_BYTES = 128L * 1024 * 1024;
    private static final long MAX_APK_BYTES = 512L * 1024 * 1024;

    private static final Pattern VERSION_PATTERN =
        Pattern.compile("^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?$");
    private static final Pattern SHA256_PATTERN = Pattern.compile("^[0-9a-fA-F]{64}$");
    private static final Pattern APK_NAME_PATTERN =
        Pattern.compile("^[A-Za-z0-9._-]+\\.apk$", Pattern.CASE_INSENSITIVE);
    private static final Pattern META_VERSION_PATTERN = Pattern.compile(
        "<meta\\s+[^>]*name\\s*=\\s*[\"']application-version[\"'][^>]*content\\s*=\\s*[\"']([^\"']+)[\"']"
            + "|<meta\\s+[^>]*content\\s*=\\s*[\"']([^\"']+)[\"'][^>]*name\\s*=\\s*[\"']application-version[\"']",
        Pattern.CASE_INSENSITIVE
    );

    private final Object taskLock = new Object();
    private AtomicBoolean activeCancel;
    private String activeRequestId;
    private File pendingApkFile;

    public static void prepareStartup(Context context) {
        String bundledVer = readBundledHtmlVersion(context);
        String nativeVer = readNativeVersion(context, bundledVer);

        SharedPreferences updatePrefs = context.getSharedPreferences(UPDATE_PREFS, Activity.MODE_PRIVATE);
        SharedPreferences capPrefs = context.getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
            Activity.MODE_PRIVATE
        );

        String otaVer = updatePrefs.getString(KEY_OTA_VERSION, "");
        if (otaVer == null || otaVer.isEmpty()) {
            return;
        }

        String minNative = updatePrefs.getString(KEY_OTA_MIN_NATIVE, otaVer);
        if (minNative == null || !VERSION_PATTERN.matcher(minNative).matches()) {
            minNative = otaVer;
        }
        String serverPath = capPrefs.getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
        boolean validBundle = serverPath != null
            && !serverPath.isEmpty()
            && new File(serverPath, "index.html").isFile();

        if (!VERSION_PATTERN.matcher(otaVer).matches()
                || compareVersions(otaVer, bundledVer) <= 0
                || compareVersions(nativeVer, minNative) < 0
                || !validBundle) {
            clearOtaPreferences(context, false);
            deleteRecursive(new File(context.getFilesDir(), "ota"));
            return;
        }

        int pendingBoots = updatePrefs.getInt(KEY_PENDING_BOOTS, 0);
        if (pendingBoots >= 2) {
            clearOtaPreferences(context, true);
            deleteRecursive(new File(context.getFilesDir(), "ota"));
            return;
        }

        updatePrefs.edit().putInt(KEY_PENDING_BOOTS, pendingBoots + 1).apply();
    }

    private static void clearOtaPreferences(Context context, boolean rolledBack) {
        context.getSharedPreferences(com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, Activity.MODE_PRIVATE)
            .edit()
            .remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH)
            .apply();
        context.getSharedPreferences(UPDATE_PREFS, Activity.MODE_PRIVATE)
            .edit()
            .remove(KEY_OTA_VERSION)
            .remove(KEY_OTA_MIN_NATIVE)
            .putInt(KEY_PENDING_BOOTS, 0)
            .putBoolean(KEY_ROLLED_BACK, rolledBack)
            .apply();
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void confirmBoot(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(UPDATE_PREFS, Activity.MODE_PRIVATE);
        prefs.edit()
            .putInt(KEY_PENDING_BOOTS, 0)
            .putBoolean(KEY_ROLLED_BACK, false)
            .apply();
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        synchronized (taskLock) {
            if (activeCancel != null && (id.isEmpty() || id.equals(activeRequestId))) {
                activeCancel.set(true);
            }
        }
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void resetOta(PluginCall call) {
        synchronized (taskLock) {
            if (activeCancel != null) {
                call.reject("busy");
                return;
            }
        }
        Context ctx = getContext();
        clearOtaPreferences(ctx, false);
        deleteRecursive(new File(ctx.getFilesDir(), "ota"));
        call.resolve(buildStatus());
        getBridge().setServerAssetPath("public");
    }

    @PluginMethod
    public void applyOta(PluginCall call) {
        String requestId = call.getString("id", UUID.randomUUID().toString());
        String version = trim(call.getString("version", ""));
        String minNativeRaw = trim(call.getString("minNativeVersion", ""));
        String minNative = minNativeRaw.isEmpty() ? version : minNativeRaw;
        String expectedSha = trim(call.getString("sha256", "")).toLowerCase(Locale.ROOT);
        List<String> urls = extractAllowedUrls(call.getArray("urls"));

        String bundledVer = readBundledHtmlVersion(getContext());
        String nativeVer = readNativeVersion(getContext(), bundledVer);

        if (!VERSION_PATTERN.matcher(version).matches() || !VERSION_PATTERN.matcher(minNative).matches()) {
            call.reject("invalid_version");
            return;
        }
        if (!SHA256_PATTERN.matcher(expectedSha).matches()) {
            call.reject("checksum_required");
            return;
        }
        if (compareVersions(nativeVer, minNative) < 0) {
            call.reject("native_upgrade_required");
            return;
        }
        if (urls.isEmpty()) {
            call.reject("invalid_url");
            return;
        }

        final AtomicBoolean cancelFlag = beginTask(requestId);
        if (cancelFlag == null) {
            call.reject("busy");
            return;
        }

        final String finalMinNative = minNative;
        execute(() -> {
            Context ctx = getContext();
            File otaRoot = new File(ctx.getFilesDir(), "ota");
            File tempZip = new File(otaRoot, "download-" + UUID.randomUUID() + ".zip");
            File stagingDir = new File(otaRoot, "staging-" + UUID.randomUUID());
            try {
                if (!otaRoot.exists() && !otaRoot.mkdirs()) {
                    throw new UpdateException("storage");
                }
                String actualSha = downloadWithFailover(requestId, urls, tempZip, MAX_OTA_BYTES, nativeVer, cancelFlag);
                if (!expectedSha.equalsIgnoreCase(actualSha)) {
                    throw new UpdateException("checksum_mismatch");
                }
                extractZipSafely(tempZip, stagingDir, cancelFlag);
                if (!new File(stagingDir, "index.html").isFile()) {
                    throw new UpdateException("invalid_bundle");
                }

                File bundlesRoot = new File(otaRoot, "bundles");
                if (!bundlesRoot.exists() && !bundlesRoot.mkdirs()) {
                    throw new UpdateException("storage");
                }
                File targetDir = new File(bundlesRoot, version);
                if (targetDir.exists()) {
                    deleteRecursive(targetDir);
                }
                if (!stagingDir.renameTo(targetDir)) {
                    throw new UpdateException("storage");
                }

                ctx.getSharedPreferences(UPDATE_PREFS, Activity.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_OTA_VERSION, version)
                    .putString(KEY_OTA_MIN_NATIVE, finalMinNative)
                    .putInt(KEY_PENDING_BOOTS, 0)
                    .putBoolean(KEY_ROLLED_BACK, false)
                    .apply();

                ctx.getSharedPreferences(com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, Activity.MODE_PRIVATE)
                    .edit()
                    .putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, targetDir.getAbsolutePath())
                    .apply();

                cleanupOldBundles(bundlesRoot, version);
                call.resolve(buildStatus());
                getBridge().setServerBasePath(targetDir.getAbsolutePath());
            } catch (UpdateException error) {
                call.reject(error.code);
            } catch (IOException error) {
                call.reject(cancelFlag.get() ? "cancelled" : "network");
            } catch (Exception error) {
                call.reject("failed");
            } finally {
                deleteRecursive(tempZip);
                deleteRecursive(stagingDir);
                endTask(cancelFlag);
            }
        });
    }

    @PluginMethod
    public void installPackage(PluginCall call) {
        String requestId = call.getString("id", UUID.randomUUID().toString());
        String version = trim(call.getString("version", ""));
        String rawFile = trim(call.getString("file", ""));
        String fileName = rawFile.isEmpty()
            ? "DeepSeek-Chat-" + version + "-debug.apk"
            : new File(rawFile).getName();
        String expectedSha = trim(call.getString("sha256", "")).toLowerCase(Locale.ROOT);
        List<String> urls = extractAllowedUrls(call.getArray("urls"));

        if (!VERSION_PATTERN.matcher(version).matches()) {
            call.reject("invalid_version");
            return;
        }
        if (!APK_NAME_PATTERN.matcher(fileName).matches()) {
            call.reject("invalid_file");
            return;
        }
        if (!expectedSha.isEmpty() && !SHA256_PATTERN.matcher(expectedSha).matches()) {
            call.reject("invalid_checksum");
            return;
        }
        if (urls.isEmpty()) {
            call.reject("invalid_url");
            return;
        }

        final AtomicBoolean cancelFlag = beginTask(requestId);
        if (cancelFlag == null) {
            call.reject("busy");
            return;
        }

        String bundledVer = readBundledHtmlVersion(getContext());
        String nativeVer = readNativeVersion(getContext(), bundledVer);

        execute(() -> {
            Context ctx = getContext();
            File updatesDir = new File(ctx.getCacheDir(), "updates");
            File tempApk = new File(updatesDir, fileName + "." + UUID.randomUUID() + ".part");
            File finalApk = new File(updatesDir, fileName);
            try {
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new UpdateException("storage");
                }
                String actualSha = downloadWithFailover(requestId, urls, tempApk, MAX_APK_BYTES, nativeVer, cancelFlag);
                if (!expectedSha.isEmpty() && !expectedSha.equalsIgnoreCase(actualSha)) {
                    throw new UpdateException("checksum_mismatch");
                }

                try (FileInputStream check = new FileInputStream(tempApk)) {
                    byte[] magic = new byte[4];
                    if (check.read(magic) != 4
                            || magic[0] != 0x50
                            || magic[1] != 0x4B
                            || magic[2] != 0x03
                            || magic[3] != 0x04) {
                        throw new UpdateException("invalid_installer");
                    }
                }

                if (finalApk.exists() && !finalApk.delete()) {
                    throw new UpdateException("storage");
                }
                if (!tempApk.renameTo(finalApk)) {
                    throw new UpdateException("storage");
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && !ctx.getPackageManager().canRequestPackageInstalls()) {
                    pendingApkFile = finalApk;
                    Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    startActivityForResult(call, permIntent, "onInstallPermissionResult");
                    return;
                }

                launchApkInstaller(finalApk);
                call.resolve(buildStatus());
            } catch (UpdateException error) {
                call.reject(error.code);
            } catch (IOException error) {
                call.reject(cancelFlag.get() ? "cancelled" : "network");
            } catch (Exception error) {
                call.reject("failed");
            } finally {
                deleteRecursive(tempApk);
                endTask(cancelFlag);
            }
        });
    }

    @ActivityCallback
    private void onInstallPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        File apk = pendingApkFile;
        pendingApkFile = null;
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !ctx.getPackageManager().canRequestPackageInstalls()) {
            call.reject("install_permission_denied");
            return;
        }
        if (apk == null || !apk.isFile()) {
            call.reject("storage");
            return;
        }
        try {
            launchApkInstaller(apk);
            call.resolve(buildStatus());
        } catch (Exception error) {
            call.reject("failed");
        }
    }

    private void launchApkInstaller(File apkFile) {
        Context ctx = getContext();
        Uri contentUri = FileProvider.getUriForFile(
            ctx,
            ctx.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent install = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(contentUri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(install);
    }

    private AtomicBoolean beginTask(String requestId) {
        synchronized (taskLock) {
            if (activeCancel != null) {
                return null;
            }
            activeCancel = new AtomicBoolean(false);
            activeRequestId = requestId;
            return activeCancel;
        }
    }

    private void endTask(AtomicBoolean flag) {
        synchronized (taskLock) {
            if (activeCancel == flag) {
                activeCancel = null;
                activeRequestId = null;
            }
        }
    }

    private String downloadWithFailover(
        String requestId,
        List<String> urls,
        File destination,
        long maxBytes,
        String nativeVer,
        AtomicBoolean cancelFlag
    ) throws IOException, UpdateException {
        IOException lastIo = null;
        for (String rawUrl : urls) {
            if (cancelFlag.get()) {
                throw new UpdateException("cancelled");
            }
            HttpURLConnection conn = null;
            try {
                conn = openFollowingRedirects(rawUrl, nativeVer);
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    lastIo = new IOException("HTTP " + code);
                    continue;
                }
                long total = conn.getContentLengthLong();
                if (total > maxBytes) {
                    throw new UpdateException("too_large");
                }

                MessageDigest sha = MessageDigest.getInstance("SHA-256");
                try (
                    InputStream input = conn.getInputStream();
                    FileOutputStream output = new FileOutputStream(destination)
                ) {
                    byte[] buffer = new byte[65536];
                    long downloaded = 0;
                    long lastEmit = 0;
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        if (cancelFlag.get()) {
                            throw new UpdateException("cancelled");
                        }
                        downloaded += read;
                        if (downloaded > maxBytes) {
                            throw new UpdateException("too_large");
                        }
                        sha.update(buffer, 0, read);
                        output.write(buffer, 0, read);
                        long now = SystemClock.elapsedRealtime();
                        if (now - lastEmit >= 120 || downloaded == total) {
                            lastEmit = now;
                            emitProgress(requestId, downloaded, total);
                        }
                    }
                    emitProgress(requestId, downloaded, total > 0 ? total : downloaded);
                }
                return toHex(sha.digest());
            } catch (UpdateException error) {
                deleteRecursive(destination);
                throw error;
            } catch (IOException error) {
                lastIo = error;
                deleteRecursive(destination);
            } catch (Exception error) {
                lastIo = new IOException(error);
                deleteRecursive(destination);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }
        if (lastIo != null) {
            throw lastIo;
        }
        throw new IOException("All update mirrors failed");
    }

    private static HttpURLConnection openFollowingRedirects(String initialUrl, String nativeVer)
        throws IOException, UpdateException {
        String current = initialUrl;
        for (int hops = 0; hops <= 5; hops++) {
            URL url = new URL(current);
            if (!isAllowedUrl(url)) {
                throw new UpdateException("invalid_url");
            }
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setUseCaches(false);
            conn.setRequestProperty("User-Agent", "DeepSeekChat-Android-Updater/" + nativeVer);

            int status = conn.getResponseCode();
            if (status == HttpURLConnection.HTTP_MOVED_PERM
                    || status == HttpURLConnection.HTTP_MOVED_TEMP
                    || status == HttpURLConnection.HTTP_SEE_OTHER
                    || status == 307
                    || status == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("Missing redirect location");
                }
                current = new URL(url, location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects");
    }

    private void emitProgress(String id, long downloaded, long total) {
        JSObject payload = new JSObject();
        payload.put("id", id);
        payload.put("downloaded", downloaded);
        payload.put("total", total);
        notifyListeners("progress", payload);
    }

    private static void extractZipSafely(File zipFile, File destinationDir, AtomicBoolean cancelFlag)
        throws IOException, UpdateException {
        if (!destinationDir.exists() && !destinationDir.mkdirs()) {
            throw new UpdateException("storage");
        }
        String canonicalRoot = destinationDir.getCanonicalPath() + File.separator;
        long totalExtracted = 0;

        try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
            ZipEntry entry;
            byte[] buffer = new byte[65536];
            while ((entry = zis.getNextEntry()) != null) {
                if (cancelFlag.get()) {
                    throw new UpdateException("cancelled");
                }
                String name = entry.getName().replace('\\', '/');
                if (name.isEmpty() || name.startsWith("/") || name.contains(":")) {
                    throw new UpdateException("invalid_bundle");
                }
                if (entry.isDirectory() || name.endsWith("/")) {
                    zis.closeEntry();
                    continue;
                }
                File outFile = new File(destinationDir, name);
                if (!outFile.getCanonicalPath().startsWith(canonicalRoot)) {
                    throw new UpdateException("invalid_bundle");
                }
                File parent = outFile.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new UpdateException("storage");
                }
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    int len;
                    while ((len = zis.read(buffer)) != -1) {
                        totalExtracted += len;
                        if (totalExtracted > MAX_OTA_BYTES * 2) {
                            throw new UpdateException("too_large");
                        }
                        fos.write(buffer, 0, len);
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private JSObject buildStatus() {
        Context ctx = getContext();
        String bundledVer = readBundledHtmlVersion(ctx);
        String nativeVer = readNativeVersion(ctx, bundledVer);
        SharedPreferences prefs = ctx.getSharedPreferences(UPDATE_PREFS, Activity.MODE_PRIVATE);
        String activeOta = prefs.getString(KEY_OTA_VERSION, "");
        boolean rolledBack = prefs.getBoolean(KEY_ROLLED_BACK, false);

        JSObject ret = new JSObject();
        ret.put("nativeVersion", nativeVer);
        ret.put("bundledVersion", bundledVer);
        ret.put("activeOtaVersion", activeOta == null ? "" : activeOta);
        ret.put("rolledBack", rolledBack);
        return ret;
    }

    private static List<String> extractAllowedUrls(JSArray array) {
        List<String> list = new ArrayList<>();
        if (array == null) {
            return list;
        }
        for (int i = 0; i < array.length(); i++) {
            try {
                String raw = trim(array.getString(i));
                if (raw.isEmpty()) {
                    continue;
                }
                URL url = new URL(raw);
                if (isAllowedUrl(url)) {
                    list.add(raw);
                }
            } catch (JSONException | IOException ignored) {
                // Skip invalid URL candidate.
            }
        }
        return list;
    }

    private static boolean isAllowedUrl(URL url) {
        String protocol = url.getProtocol().toLowerCase(Locale.ROOT);
        if ("https".equals(protocol)) {
            return true;
        }
        if ("http".equals(protocol)) {
            String host = url.getHost().toLowerCase(Locale.ROOT);
            return "127.0.0.1".equals(host) || "localhost".equals(host);
        }
        return false;
    }

    private static String readNativeVersion(Context context, String fallback) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (info.versionName != null) {
                String v = info.versionName.trim();
                if (VERSION_PATTERN.matcher(v).matches()) {
                    return v;
                }
            }
        } catch (Exception ignored) {
            // Fall through.
        }
        return fallback;
    }

    private static String readBundledHtmlVersion(Context context) {
        try (InputStream is = context.getAssets().open("public/index.html")) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int len;
            while ((len = is.read(buf)) != -1) {
                bos.write(buf, 0, len);
            }
            String html = new String(bos.toByteArray(), StandardCharsets.UTF_8);
            Matcher matcher = META_VERSION_PATTERN.matcher(html);
            if (matcher.find()) {
                String raw = matcher.group(1) != null ? matcher.group(1) : matcher.group(2);
                if (raw != null && VERSION_PATTERN.matcher(raw.trim()).matches()) {
                    return raw.trim();
                }
            }
        } catch (Exception ignored) {
            // Fall through.
        }
        return "0.0.0";
    }

    public static int compareVersions(String left, String right) {
        String[] preA = new String[1];
        String[] preB = new String[1];
        int[] a = parseVersion(left, preA);
        int[] b = parseVersion(right, preB);
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) {
                return Integer.compare(a[i], b[i]);
            }
        }
        if (preA[0].isEmpty() && preB[0].isEmpty()) {
            return 0;
        }
        if (preA[0].isEmpty()) {
            return 1;
        }
        if (preB[0].isEmpty()) {
            return -1;
        }
        return preA[0].compareTo(preB[0]);
    }

    private static int[] parseVersion(String raw, String[] prereleaseOut) {
        prereleaseOut[0] = "";
        String clean = trim(raw);
        if (clean.startsWith("v") || clean.startsWith("V")) {
            clean = clean.substring(1);
        }
        int dash = clean.indexOf('-');
        if (dash >= 0) {
            prereleaseOut[0] = clean.substring(dash + 1);
            clean = clean.substring(0, dash);
        }
        String[] parts = clean.split("\\.");
        int[] nums = new int[3];
        for (int i = 0; i < 3 && i < parts.length; i++) {
            try {
                nums[i] = Integer.parseInt(parts[i]);
            } catch (NumberFormatException ignored) {
                nums[i] = 0;
            }
        }
        return nums;
    }

    private static void cleanupOldBundles(File bundlesRoot, String keepVersion) {
        File[] children = bundlesRoot.listFiles();
        if (children == null) {
            return;
        }
        for (File child : children) {
            if (keepVersion != null && keepVersion.equals(child.getName())) {
                continue;
            }
            deleteRecursive(child);
        }
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) {
            return;
        }
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static String trim(String s) {
        return s == null ? "" : s.trim();
    }

    private static final class UpdateException extends Exception {
        final String code;

        UpdateException(String code) {
            super(code);
            this.code = code;
        }
    }
}
