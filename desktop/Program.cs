using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var window = new ChatWindow();
        Application.Run(window);
        if (window.PendingInstallerPath is not null)
        {
            try
            {
                Process.Start(new ProcessStartInfo(window.PendingInstallerPath)
                {
                    UseShellExecute = true,
                });
            }
            catch (Exception error)
            {
                MessageBox.Show((ChatWindow.Chinese ? "无法启动更新安装程序。" :
                    "Could not launch the update installer.") + "\n\n" + error.Message,
                    window.Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            return;
        }
        if (!window.RestartRequested) return;

        try
        {
            using var browser = window.RestartBrowser;
            // WebView2 can share its browser process. Wait before opening the same profile with new options.
            if (browser is not null && !browser.WaitForExit(10000))
            {
                throw new TimeoutException(ChatWindow.Chinese
                    ? "请关闭其他桌面工作台窗口，再重新打开应用。"
                    : "Close any other Desktop Workspace windows, then reopen the app.");
            }
            using var next = Process.Start(new ProcessStartInfo(Application.ExecutablePath)
            {
                UseShellExecute = false,
                WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
            });
        }
        catch (Exception error)
        {
            MessageBox.Show((ChatWindow.Chinese ? "代理设置已保存，但无法自动重启。" :
                "The proxy settings were saved, but automatic restart failed.") + "\n\n" + error.Message,
                window.Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

internal sealed class ChatWindow : Form
{
    internal static readonly bool Chinese = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
    private const string Host = "desktop.chat-demo.localhost";
    internal const string IndexUrl = "https://" + Host + "/index.html";
    private const string Csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "font-src 'self'; connect-src 'self' https: http:; img-src 'self' data: blob: https: http:; "
        + "media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'";

    private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    private byte[] activeIndex = Array.Empty<byte>();
    private NvidiaRelay? relay;
    private TaskWorkspaceBridge? taskWorkspace;
    internal bool RestartRequested { get; private set; }
    internal Process? RestartBrowser { get; private set; }
    internal string? PendingInstallerPath { get; private set; }

    public ChatWindow()
    {
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        Text = Chinese ? "桌面工作台" : "Desktop Workspace";
        Width = 1180;
        Height = 820;
        MinimumSize = new Size(420, 520);
        StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Controls.Add(view);
    }

    protected override void OnLoad(EventArgs args)
    {
        base.OnLoad(args);
        if (WindowState != FormWindowState.Normal) return;

        var area = Screen.FromControl(this).WorkingArea;
        var width = Math.Min((int)Math.Round(1220 * DeviceDpi / 96.0), area.Width);
        var height = Math.Min((int)Math.Round(800 * DeviceDpi / 96.0), area.Height);
        Bounds = new Rectangle(
            area.Left + (area.Width - width) / 2,
            area.Top + (area.Height - height) / 2,
            width, height);
    }

    protected override async void OnShown(EventArgs args)
    {
        base.OnShown(args);
        try
        {
            await InitializeView();
        }
        catch (Exception error)
        {
            if (IsDisposed) return;
            var message = error is WebView2RuntimeNotFoundException
                ? (Chinese ? "缺少 Microsoft Edge WebView2 运行时。请重新运行桌面工作台安装程序。"
                    : "Microsoft Edge WebView2 Runtime is missing. Run Desktop Workspace setup again.")
                : (Chinese ? "无法启动桌面工作台。" : "Desktop Workspace could not start.") + "\n\n" + error.Message;
            MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private async Task InitializeView()
    {
        var bundledAssets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dist");
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var profileRoot = Path.Combine(local, "Chat Demo WebView2");
        var startup = AppUpdater.ResolveStartupAssets(bundledAssets, profileRoot);
        activeIndex = File.ReadAllBytes(Path.Combine(startup.ActiveAssets, "index.html"));
        var proxyFile = Path.Combine(profileRoot, DesktopProxy.FileName);
        DesktopProxy.Activate(DesktopProxy.Read(proxyFile));
        var environment = await InitializeEnvironmentWithFallback(profileRoot);
        if (environment == null || IsDisposed) return;

        var core = view.CoreWebView2;
        Configure(core, interactiveApp: true);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(
            "window.__workspaceModelSettings = 1; window.__workspaceCloudflareImages = 1; window.__workspaceDesktopProxy = 1; window.__workspaceDesktopProxyRestart = 1; window.__workspaceAppUpdate = 1;");
        core.AddWebResourceRequestedFilter(IndexUrl, CoreWebView2WebResourceContext.Document,
            CoreWebView2WebResourceRequestSourceKinds.Document);
        core.WebResourceRequested += (_, args) =>
        {
            args.Response = environment.CreateWebResourceResponse(new MemoryStream(activeIndex, writable: false),
                200, "OK", "Content-Type: text/html; charset=utf-8\r\nContent-Security-Policy: " + Csp);
        };
        core.SetVirtualHostNameToFolderMapping(Host, startup.ActiveAssets, CoreWebView2HostResourceAccessKind.Deny);
        core.NavigationStarting += (_, args) =>
        {
            if (args.Uri == IndexUrl) return;
            args.Cancel = true;
            if (args.IsUserInitiated) OpenExternal(args.Uri);
        };
        core.FrameNavigationStarting += (_, args) => args.Cancel = true;
        core.NewWindowRequested += HandleNewWindow;
        relay = new NvidiaRelay(core);
        taskWorkspace = new TaskWorkspaceBridge(
            core,
            title => TaskFolderPicker.Select(this, title),
            TaskWorkspace.Open,
            proxyFile,
            QueueProxyRestart,
            startup,
            bundledAssets,
            profileRoot,
            SwitchAssetsAndReload,
            QueueInstallerLaunch,
            action =>
            {
                if (!IsDisposed) BeginInvoke(action);
            });
        core.Navigate(IndexUrl);
    }

    private void SwitchAssetsAndReload(string nextAssets)
    {
        if (IsDisposed) return;
        void Apply()
        {
            if (IsDisposed || view.CoreWebView2 is null) return;
            activeIndex = File.ReadAllBytes(Path.Combine(nextAssets, "index.html"));
            view.CoreWebView2.SetVirtualHostNameToFolderMapping(Host, nextAssets, CoreWebView2HostResourceAccessKind.Deny);
            BeginInvoke((Action)(() =>
            {
                if (!IsDisposed && view.CoreWebView2 is not null) view.CoreWebView2.Reload();
            }));
        }
        if (InvokeRequired) Invoke((Action)Apply);
        else Apply();
    }

    private void QueueInstallerLaunch(string installerPath)
    {
        if (IsDisposed) return;
        PendingInstallerPath = installerPath;
        BeginInvoke((Action)(() =>
        {
            if (!IsDisposed) Close();
        }));
    }

    private void QueueProxyRestart()
    {
        if (RestartRequested || IsDisposed) throw new InvalidOperationException();
        try
        {
            RestartBrowser = Process.GetProcessById((int)view.CoreWebView2.BrowserProcessId);
            // Hold the handle so a recycled process id cannot delay the new launch.
            _ = RestartBrowser.Handle;
        }
        catch (Exception error) when (error is ArgumentException || error is InvalidOperationException)
        {
            RestartBrowser?.Dispose();
            RestartBrowser = null;
        }
        RestartRequested = true;
        BeginInvoke((Action)Close);
    }

    private async Task<CoreWebView2Environment?> InitializeEnvironmentWithFallback(string profileRoot)
    {
        var options = new CoreWebView2EnvironmentOptions();
        if (DesktopProxy.ActiveAddress.Length != 0)
        {
            options.AdditionalBrowserArguments = "--proxy-server=" + DesktopProxy.ActiveAddress
                + " --proxy-bypass-list=\"<-loopback>;localhost;*.localhost;127.0.0.0/8;[::1]\"";
        }
        try
        {
            var primary = await CoreWebView2Environment.CreateAsync(
                userDataFolder: Path.Combine(profileRoot, "Profile"), options: options);
            if (IsDisposed) return null;
            await view.EnsureCoreWebView2Async(primary);
            return IsDisposed ? null : primary;
        }
        catch (COMException ex) when (ex.HResult == unchecked((int)0x800700AA))
        {
            // Another ChatDemo.exe executable owns the default WebView2 profile; isolate by path hash.
            var slotFolder = Path.Combine(profileRoot, "Profile-" + ExecutableSlot());
            var fallback = await CoreWebView2Environment.CreateAsync(userDataFolder: slotFolder, options: options);
            if (IsDisposed) return null;
            await view.EnsureCoreWebView2Async(fallback);
            return IsDisposed ? null : fallback;
        }
    }

    private static string ExecutableSlot()
    {
        var exePath = Path.GetFullPath(Application.ExecutablePath).ToUpperInvariant();
        using (var sha = SHA256.Create())
        {
            var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(exePath));
            return BitConverter.ToString(hash, 0, 4).Replace("-", "").ToLowerInvariant();
        }
    }

    private static void Configure(CoreWebView2 core, bool interactiveApp)
    {
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = interactiveApp;
        core.Settings.IsScriptEnabled = interactiveApp;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.PermissionRequested += (_, args) =>
        {
            if (interactiveApp && args.PermissionKind == CoreWebView2PermissionKind.Microphone
                && Uri.TryCreate(args.Uri, UriKind.Absolute, out var site)
                && site.Scheme == "https" && site.Host == Host && site.IsDefaultPort)
            {
                return;
            }
            args.State = CoreWebView2PermissionState.Deny;
        };
    }

    private async void HandleNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        args.Handled = true;
        if (!args.IsUserInitiated) return;
        if (!args.Uri.StartsWith("blob:https://" + Host + "/", StringComparison.Ordinal))
        {
            OpenExternal(args.Uri);
            return;
        }

        using (args.GetDeferral())
        {
            var preview = new Form
            {
                AutoScaleDimensions = new SizeF(96F, 96F),
                AutoScaleMode = AutoScaleMode.Dpi,
                Text = this.Text,
                Width = 900,
                Height = 650,
                Icon = Icon,
            };
            var contents = new WebView2 { Dock = DockStyle.Fill };
            preview.Controls.Add(contents);
            try
            {
                preview.Show(this);
                await contents.EnsureCoreWebView2Async(view.CoreWebView2.Environment);
                var core = contents.CoreWebView2;
                Configure(core, interactiveApp: false);
                var address = args.Uri;
                core.NavigationStarting += (_, navigation) => navigation.Cancel = navigation.Uri != address;
                core.FrameNavigationStarting += (_, navigation) => navigation.Cancel = true;
                core.NewWindowRequested += (_, request) => request.Handled = true;
                args.NewWindow = core;
            }
            catch (Exception)
            {
                preview.Close();
            }
        }
    }

    private static void OpenExternal(string address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri)
            || (uri.Scheme != "https" && uri.Scheme != "http")) return;
        try
        {
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch (System.ComponentModel.Win32Exception)
        {
            // No system browser is associated with this URL.
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs args)
    {
        taskWorkspace?.Dispose();
        relay?.Dispose();
        if (RestartRequested) view.Dispose();
        base.OnFormClosed(args);
    }
}
