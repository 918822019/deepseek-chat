using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class AppUpdater : IDisposable
{
    internal const string Channel = "app-update";
    internal const string ProgressChannel = "app-update-progress";
    private const long MaxOtaBytes = 128L * 1024 * 1024;
    private const long MaxInstallerBytes = 512L * 1024 * 1024;

    private static readonly Regex VersionPattern = new Regex(@"\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\z");
    private static readonly Regex Sha256Pattern = new Regex(@"\A[0-9a-fA-F]{64}\z");
    private static readonly Regex FileNamePattern = new Regex(@"\A[A-Za-z0-9._-]+\.exe\z", RegexOptions.IgnoreCase);
    private static readonly Regex MetaVersionPattern = new Regex(
        @"<meta\s+[^>]*name\s*=\s*[""']application-version[""'][^>]*content\s*=\s*[""']([^""']+)[""']|<meta\s+[^>]*content\s*=\s*[""']([^""']+)[""'][^>]*name\s*=\s*[""']application-version[""']",
        RegexOptions.IgnoreCase);

    private readonly string bundledAssets;
    private readonly string profileRoot;
    private readonly string nativeVersion;
    private readonly string bundledVersion;
    private readonly Action<string> applyAssets;
    private readonly Action<string> scheduleInstaller;
    private readonly Action<object> emit;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 2 * 1024 * 1024 };
    private readonly HttpClient http;
    private string activeOtaVersion;
    private bool rolledBack;
    private CancellationTokenSource? pending;
    private Guid pendingId;
    private bool disposed;

    internal sealed class StartupResolution
    {
        public string ActiveAssets = "";
        public string NativeVersion = "";
        public string BundledVersion = "";
        public string ActiveOtaVersion = "";
        public bool RolledBack;
    }

    private sealed class ActiveOtaState
    {
        public string? Version { get; set; }
        public string? MinNativeVersion { get; set; }
        public string? Sha256 { get; set; }
        public int PendingBoots { get; set; }
    }

    private sealed class UpdatePayload
    {
        public string? Version { get; set; }
        public string? MinNativeVersion { get; set; }
        public string? Sha256 { get; set; }
        public string? File { get; set; }
        public string[]? Urls { get; set; }
    }

    private sealed class UpdateFailure : Exception
    {
        public string Code { get; }
        public UpdateFailure(string code) : base(code) => Code = code;
    }

    internal static StartupResolution ResolveStartupAssets(string bundledAssets, string profileRoot)
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        var bundledVer = ReadHtmlVersion(Path.Combine(bundledAssets, "index.html")) ?? "0.0.0";
        var nativeVer = ReadNativeVersion(bundledVer);
        var resolution = new StartupResolution
        {
            ActiveAssets = bundledAssets,
            NativeVersion = nativeVer,
            BundledVersion = bundledVer,
            ActiveOtaVersion = "",
            RolledBack = false,
        };

        var otaRoot = Path.Combine(profileRoot, "ota");
        var statePath = Path.Combine(otaRoot, "active.json");
        if (!File.Exists(statePath)) return resolution;

        var serializer = new JavaScriptSerializer();
        ActiveOtaState? state = null;
        try
        {
            state = serializer.Deserialize<ActiveOtaState>(File.ReadAllText(statePath, Encoding.UTF8));
        }
        catch
        {
            TryDeleteFile(statePath);
            return resolution;
        }

        if (state is null || string.IsNullOrWhiteSpace(state.Version) || !VersionPattern.IsMatch(state.Version!))
        {
            TryDeleteFile(statePath);
            return resolution;
        }

        var otaVersion = state.Version!;
        var minNative = !string.IsNullOrWhiteSpace(state.MinNativeVersion) && VersionPattern.IsMatch(state.MinNativeVersion!)
            ? state.MinNativeVersion!
            : otaVersion;
        var bundleDir = Path.Combine(otaRoot, "bundles", otaVersion);
        var bundleIndex = Path.Combine(bundleDir, "index.html");

        // If native app was upgraded to match or exceed OTA, or native shell is older than minNativeVersion, clear OTA.
        if (CompareVersions(otaVersion, bundledVer) <= 0 ||
            CompareVersions(nativeVer, minNative) < 0 ||
            !File.Exists(bundleIndex))
        {
            TryDeleteFile(statePath);
            CleanupOldBundles(Path.Combine(otaRoot, "bundles"), keepVersion: null);
            return resolution;
        }

        if (state.PendingBoots >= 2)
        {
            // Automatic rollback if two consecutive launches failed to reach frontend boot confirmation.
            TryDeleteFile(statePath);
            CleanupOldBundles(Path.Combine(otaRoot, "bundles"), keepVersion: null);
            resolution.RolledBack = true;
            return resolution;
        }

        state.PendingBoots += 1;
        WriteStateAtomic(statePath, serializer.Serialize(state));
        resolution.ActiveAssets = bundleDir;
        resolution.ActiveOtaVersion = otaVersion;
        return resolution;
    }

    internal AppUpdater(
        StartupResolution startup,
        string bundledAssets,
        string profileRoot,
        Action<string> applyAssets,
        Action<string> scheduleInstaller,
        Action<object> emit)
    {
        this.bundledAssets = bundledAssets;
        this.profileRoot = profileRoot;
        nativeVersion = startup.NativeVersion;
        bundledVersion = startup.BundledVersion;
        activeOtaVersion = startup.ActiveOtaVersion;
        rolledBack = startup.RolledBack;
        this.applyAssets = applyAssets;
        this.scheduleInstaller = scheduleInstaller;
        this.emit = emit;

        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = true,
            MaxAutomaticRedirections = 5,
            UseCookies = false,
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
        };
        if (DesktopProxy.ActiveAddress.Length != 0)
        {
            handler.Proxy = new WebProxy(new Uri(DesktopProxy.ActiveAddress), BypassOnLocal: true);
            handler.UseProxy = true;
        }
        http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMinutes(10),
        };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("DesktopWorkspace-Updater/" + nativeVersion);
    }

    internal async Task<object?> Handle(Guid id, string? action, string? payloadJson)
    {
        if (action == "cancel")
        {
            if (pendingId == id) pending?.Cancel();
            return Result(id, DescribeStatus());
        }
        if (action == "status")
        {
            return Result(id, DescribeStatus());
        }
        if (action == "confirm-boot")
        {
            ConfirmBoot();
            return Result(id, DescribeStatus());
        }
        if (action == "reset-ota")
        {
            if (pending is not null) return Error(id, "busy");
            ResetOta();
            return Result(id, DescribeStatus());
        }
        if (action != "apply-ota" && action != "install-package")
        {
            return Error(id, "invalid_action");
        }
        if (pending is not null)
        {
            return Error(id, "busy");
        }

        UpdatePayload? payload;
        try
        {
            payload = string.IsNullOrWhiteSpace(payloadJson)
                ? null
                : json.Deserialize<UpdatePayload>(payloadJson!);
        }
        catch
        {
            return Error(id, "invalid_payload");
        }
        if (payload is null) return Error(id, "invalid_payload");

        using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        pending = cts;
        pendingId = id;
        try
        {
            if (action == "apply-ota")
            {
                await ApplyOtaAsync(id, payload, cts.Token);
                return Result(id, DescribeStatus());
            }
            var installerPath = await DownloadInstallerAsync(id, payload, cts.Token);
            var status = DescribeStatus();
            scheduleInstaller(installerPath);
            return Result(id, status);
        }
        catch (UpdateFailure failure) { return Error(id, failure.Code); }
        catch (OperationCanceledException) { return Error(id, "cancelled"); }
        catch (HttpRequestException) { return Error(id, "network"); }
        catch (IOException) { return Error(id, "storage"); }
        catch (UnauthorizedAccessException) { return Error(id, "storage"); }
        catch (Exception) { return Error(id, "failed"); }
        finally
        {
            pending = null;
        }
    }

    private object DescribeStatus() => new
    {
        nativeVersion,
        bundledVersion,
        activeOtaVersion,
        rolledBack,
    };

    private void ConfirmBoot()
    {
        rolledBack = false;
        var statePath = Path.Combine(profileRoot, "ota", "active.json");
        if (!File.Exists(statePath)) return;
        try
        {
            var state = json.Deserialize<ActiveOtaState>(File.ReadAllText(statePath, Encoding.UTF8));
            if (state is not null && state.PendingBoots != 0)
            {
                state.PendingBoots = 0;
                WriteStateAtomic(statePath, json.Serialize(state));
            }
        }
        catch
        {
            // Ignore transient read issues during boot confirmation.
        }
    }

    private void ResetOta()
    {
        var otaRoot = Path.Combine(profileRoot, "ota");
        TryDeleteFile(Path.Combine(otaRoot, "active.json"));
        activeOtaVersion = "";
        rolledBack = false;
        applyAssets(bundledAssets);
        CleanupOldBundles(Path.Combine(otaRoot, "bundles"), keepVersion: null);
    }

    private async Task ApplyOtaAsync(Guid requestId, UpdatePayload payload, CancellationToken cancellation)
    {
        var version = payload.Version?.Trim() ?? "";
        var minNative = string.IsNullOrWhiteSpace(payload.MinNativeVersion)
            ? version
            : payload.MinNativeVersion!.Trim();
        var expectedSha = payload.Sha256?.Trim().ToLowerInvariant() ?? "";

        if (!VersionPattern.IsMatch(version) || !VersionPattern.IsMatch(minNative))
            throw new UpdateFailure("invalid_version");
        if (!Sha256Pattern.IsMatch(expectedSha))
            throw new UpdateFailure("checksum_required");
        if (CompareVersions(nativeVersion, minNative) < 0)
            throw new UpdateFailure("native_upgrade_required");

        var urls = FilterAllowedUrls(payload.Urls);
        if (urls.Count == 0) throw new UpdateFailure("invalid_url");

        var otaRoot = Path.Combine(profileRoot, "ota");
        Directory.CreateDirectory(otaRoot);
        var tempZip = Path.Combine(otaRoot, "download-" + Guid.NewGuid().ToString("N") + ".zip");
        var stagingDir = Path.Combine(otaRoot, "staging-" + Guid.NewGuid().ToString("N"));

        try
        {
            var actualSha = await DownloadWithFailoverAsync(requestId, urls, tempZip, MaxOtaBytes, cancellation);
            if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
            {
                throw new UpdateFailure("checksum_mismatch");
            }

            await Task.Run(() => ExtractZipSafely(tempZip, stagingDir, cancellation), cancellation);

            var indexFile = Path.Combine(stagingDir, "index.html");
            if (!File.Exists(indexFile))
            {
                throw new UpdateFailure("invalid_bundle");
            }

            var bundlesRoot = Path.Combine(otaRoot, "bundles");
            Directory.CreateDirectory(bundlesRoot);
            var targetDir = Path.Combine(bundlesRoot, version);
            if (Directory.Exists(targetDir))
            {
                var backupDir = Path.Combine(otaRoot, "old-" + Guid.NewGuid().ToString("N"));
                Directory.Move(targetDir, backupDir);
                TryDeleteDirectory(backupDir);
            }
            Directory.Move(stagingDir, targetDir);

            var state = new ActiveOtaState
            {
                Version = version,
                MinNativeVersion = minNative,
                Sha256 = expectedSha,
                PendingBoots = 0,
            };
            WriteStateAtomic(Path.Combine(otaRoot, "active.json"), json.Serialize(state));
            activeOtaVersion = version;
            rolledBack = false;
            applyAssets(targetDir);
            CleanupOldBundles(bundlesRoot, keepVersion: version);
        }
        finally
        {
            TryDeleteFile(tempZip);
            TryDeleteDirectory(stagingDir);
        }
    }

    private async Task<string> DownloadInstallerAsync(Guid requestId, UpdatePayload payload, CancellationToken cancellation)
    {
        var version = payload.Version?.Trim() ?? "";
        if (!VersionPattern.IsMatch(version)) throw new UpdateFailure("invalid_version");

        var fileName = string.IsNullOrWhiteSpace(payload.File)
            ? $"Desktop-Workspace-{version}-x64-setup.exe"
            : Path.GetFileName(payload.File!.Trim());
        if (!FileNamePattern.IsMatch(fileName)) throw new UpdateFailure("invalid_file");

        var expectedSha = payload.Sha256?.Trim().ToLowerInvariant() ?? "";
        if (expectedSha.Length != 0 && !Sha256Pattern.IsMatch(expectedSha))
            throw new UpdateFailure("invalid_checksum");

        var urls = FilterAllowedUrls(payload.Urls);
        if (urls.Count == 0) throw new UpdateFailure("invalid_url");

        var updatesDir = Path.Combine(profileRoot, "updates");
        Directory.CreateDirectory(updatesDir);
        var tempFile = Path.Combine(updatesDir, fileName + "." + Guid.NewGuid().ToString("N") + ".part");
        var finalFile = Path.Combine(updatesDir, fileName);

        try
        {
            var actualSha = await DownloadWithFailoverAsync(requestId, urls, tempFile, MaxInstallerBytes, cancellation);
            if (expectedSha.Length != 0 && !string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
            {
                throw new UpdateFailure("checksum_mismatch");
            }

            // Verify PE executable magic bytes ('MZ') so error pages are never launched.
            using (var check = new FileStream(tempFile, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (check.Length < 4096 || check.ReadByte() != 'M' || check.ReadByte() != 'Z')
                {
                    throw new UpdateFailure("invalid_installer");
                }
            }

            if (File.Exists(finalFile)) File.Delete(finalFile);
            File.Move(tempFile, finalFile);
            return finalFile;
        }
        finally
        {
            TryDeleteFile(tempFile);
        }
    }

    private async Task<string> DownloadWithFailoverAsync(
        Guid requestId,
        List<Uri> urls,
        string destination,
        long maxBytes,
        CancellationToken cancellation)
    {
        Exception? lastError = null;
        foreach (var uri in urls)
        {
            cancellation.ThrowIfCancellationRequested();
            try
            {
                using var response = await http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, cancellation);
                if (!response.IsSuccessStatusCode)
                {
                    lastError = new HttpRequestException("HTTP " + (int)response.StatusCode);
                    continue;
                }
                var total = response.Content.Headers.ContentLength ?? -1L;
                if (total > maxBytes) throw new UpdateFailure("too_large");

                using var sha = SHA256.Create();
                using var source = await response.Content.ReadAsStreamAsync();
                using (var output = new FileStream(destination, FileMode.Create, FileAccess.Write, FileShare.None, 65536, useAsync: true))
                {
                    var buffer = new byte[65536];
                    long downloaded = 0;
                    var lastReport = 0L;
                    int read;
                    while ((read = await source.ReadAsync(buffer, 0, buffer.Length, cancellation)) > 0)
                    {
                        downloaded += read;
                        if (downloaded > maxBytes) throw new UpdateFailure("too_large");
                        sha.TransformBlock(buffer, 0, read, null, 0);
                        await output.WriteAsync(buffer, 0, read, cancellation);
                        var now = Environment.TickCount;
                        if (now - lastReport >= 120 || downloaded == total)
                        {
                            lastReport = now;
                            ReportProgress(requestId, downloaded, total);
                        }
                    }
                    sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                    ReportProgress(requestId, downloaded, total > 0 ? total : downloaded);
                }
                return BitConverter.ToString(sha.Hash!).Replace("-", "").ToLowerInvariant();
            }
            catch (UpdateFailure)
            {
                throw;
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception error)
            {
                lastError = error;
                TryDeleteFile(destination);
            }
        }
        throw lastError ?? new HttpRequestException("All update mirrors failed.");
    }

    private void ReportProgress(Guid id, long downloaded, long total)
    {
        if (disposed) return;
        emit(new
        {
            id = id.ToString("D"),
            channel = ProgressChannel,
            value = new { downloaded, total },
        });
    }

    private static void ExtractZipSafely(string zipPath, string destinationDir, CancellationToken cancellation)
    {
        Directory.CreateDirectory(destinationDir);
        var fullRoot = Path.GetFullPath(destinationDir);
        if (!fullRoot.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal))
        {
            fullRoot += Path.DirectorySeparatorChar;
        }

        using var stream = new FileStream(zipPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        long extractedBytes = 0;

        foreach (var entry in archive.Entries)
        {
            cancellation.ThrowIfCancellationRequested();
            var rawName = entry.FullName.Replace('\\', '/');
            if (string.IsNullOrEmpty(rawName) || rawName.StartsWith("/", StringComparison.Ordinal) || rawName.Contains(":"))
            {
                throw new UpdateFailure("invalid_bundle");
            }
            if (rawName.EndsWith("/", StringComparison.Ordinal)) continue;

            var combined = Path.GetFullPath(Path.Combine(destinationDir, rawName.Replace('/', Path.DirectorySeparatorChar)));
            if (!combined.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
            {
                throw new UpdateFailure("invalid_bundle");
            }

            Directory.CreateDirectory(Path.GetDirectoryName(combined)!);
            using var entryStream = entry.Open();
            using var outFile = new FileStream(combined, FileMode.Create, FileAccess.Write, FileShare.None);
            var buffer = new byte[65536];
            int read;
            while ((read = entryStream.Read(buffer, 0, buffer.Length)) > 0)
            {
                extractedBytes += read;
                if (extractedBytes > MaxOtaBytes * 2) throw new UpdateFailure("too_large");
                outFile.Write(buffer, 0, read);
            }
        }
    }

    private static List<Uri> FilterAllowedUrls(string[]? rawUrls)
    {
        var result = new List<Uri>();
        if (rawUrls is null) return result;
        foreach (var item in rawUrls)
        {
            if (string.IsNullOrWhiteSpace(item)) continue;
            if (!Uri.TryCreate(item.Trim(), UriKind.Absolute, out var uri)) continue;
            var https = string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase);
            var loopback = string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase) && uri.IsLoopback;
            if (https || loopback) result.Add(uri);
        }
        return result;
    }

    internal static int CompareVersions(string left, string right)
    {
        var a = ParseCoreVersion(left, out var preA);
        var b = ParseCoreVersion(right, out var preB);
        for (var i = 0; i < 3; i++)
        {
            if (a[i] != b[i]) return a[i].CompareTo(b[i]);
        }
        if (preA.Length == 0 && preB.Length == 0) return 0;
        if (preA.Length == 0) return 1;
        if (preB.Length == 0) return -1;
        return string.CompareOrdinal(preA, preB);
    }

    private static int[] ParseCoreVersion(string value, out string prerelease)
    {
        prerelease = "";
        var clean = (value ?? "").Trim();
        if (clean.StartsWith("v", StringComparison.OrdinalIgnoreCase)) clean = clean.Substring(1);
        var dash = clean.IndexOf('-');
        if (dash >= 0)
        {
            prerelease = clean.Substring(dash + 1);
            clean = clean.Substring(0, dash);
        }
        var parts = clean.Split('.');
        var nums = new int[3];
        for (var i = 0; i < 3 && i < parts.Length; i++)
        {
            int.TryParse(parts[i], out nums[i]);
        }
        return nums;
    }

    private static string ReadNativeVersion(string fallback)
    {
        try
        {
            var info = FileVersionInfo.GetVersionInfo(Application.ExecutablePath);
            var raw = info.ProductVersion ?? "";
            var plus = raw.IndexOf('+');
            if (plus >= 0) raw = raw.Substring(0, plus);
            raw = raw.Trim();
            if (VersionPattern.IsMatch(raw)) return raw;
        }
        catch { }

        var asmVer = Assembly.GetExecutingAssembly().GetName().Version;
        if (asmVer is not null)
        {
            return $"{asmVer.Major}.{asmVer.Minor}.{Math.Max(0, asmVer.Build)}";
        }
        return fallback;
    }

    private static string? ReadHtmlVersion(string indexPath)
    {
        try
        {
            if (!File.Exists(indexPath)) return null;
            var html = File.ReadAllText(indexPath, Encoding.UTF8);
            var match = MetaVersionPattern.Match(html);
            if (!match.Success) return null;
            var value = (match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value).Trim();
            return VersionPattern.IsMatch(value) ? value : null;
        }
        catch
        {
            return null;
        }
    }

    private static void WriteStateAtomic(string path, string content)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = path + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temp, content, new UTF8Encoding(false));
            if (File.Exists(path)) File.Replace(temp, path, null);
            else File.Move(temp, path);
        }
        finally
        {
            TryDeleteFile(temp);
        }
    }

    private static void CleanupOldBundles(string bundlesDir, string? keepVersion)
    {
        try
        {
            if (!Directory.Exists(bundlesDir)) return;
            foreach (var dir in Directory.GetDirectories(bundlesDir))
            {
                var name = Path.GetFileName(dir);
                if (keepVersion is not null && string.Equals(name, keepVersion, StringComparison.OrdinalIgnoreCase))
                    continue;
                TryDeleteDirectory(dir);
            }
        }
        catch { }
    }

    private static void TryDeleteFile(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, recursive: true); } catch { }
    }

    private static object Result(Guid id, object value) => new { id = id.ToString("D"), channel = Channel, value };
    private static object Error(Guid id, string error) => new { id = id.ToString("D"), channel = Channel, error };

    public void Dispose()
    {
        disposed = true;
        pending?.Cancel();
        http.Dispose();
    }
}
