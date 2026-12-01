using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal sealed class ModelSettingsStore
{
    internal const string Channel = "model-settings";
    private static readonly Regex Slot = new Regex(@"\A(?:connection:(?:active|deepseek|nvidia|modelscope|custom)|chat-demo:api-key:(?:deepseek|nvidia|modelscope|custom)(?::[^\r\n\0]+)?)\z");
    private readonly string directory;
    internal ModelSettingsStore()
    {
        var isolated = Environment.GetEnvironmentVariable("DESKTOP_WORKSPACE_MODEL_SETTINGS_DIR");
        directory = Path.GetFullPath(string.IsNullOrEmpty(isolated)
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Chat Demo WebView2", "ModelSettings")
            : isolated);
    }

    private static string Hash(string name)
    {
        using var sha = SHA256.Create();
        return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(name))).Replace("-", "");
    }

    internal string? Handle(string? action, string? scope, string? value)
    {
        if (scope == null || scope.Length > 4096 || !Slot.IsMatch(scope) ||
            (action != "read" && action != "save" && action != "seed") ||
            (action != "read" && (value == null || value.Length > 32768))) throw new ArgumentException();
        return Access(action!, scope, value);
    }

    internal string? CloudflareImageSettings(string? replacement = null) =>
        Access(replacement == null ? "read" : "save", "image-generation:cloudflare", replacement);

    private string? Access(string action, string scope, string? value)
    {
        var file = Path.Combine(directory, Hash(scope) + ".dat");
        using var gate = new Mutex(false, @"Local\DesktopWorkspaceModel-" + Hash(file.ToUpperInvariant()));
        try { if (!gate.WaitOne(TimeSpan.FromSeconds(5))) throw new IOException(); }
        catch (AbandonedMutexException) { /* The previous writer stopped; only complete files are published. */ }
        try
        {
            var entropy = Encoding.UTF8.GetBytes("Desktop Workspace model settings v1/" + scope);
            if (action == "read" || (action == "seed" && File.Exists(file)))
            {
                try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(file), entropy, DataProtectionScope.CurrentUser)); }
                catch (FileNotFoundException) { return null; }
                catch (DirectoryNotFoundException) { return null; }
            }
            Directory.CreateDirectory(directory);
            var temp = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                var encrypted = ProtectedData.Protect(Encoding.UTF8.GetBytes(value!), entropy, DataProtectionScope.CurrentUser);
                using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    stream.Write(encrypted, 0, encrypted.Length);
                    stream.Flush(true);
                }
                if (File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            return action == "seed" ? value : null;
        }
        finally { gate.ReleaseMutex(); }
    }
}
