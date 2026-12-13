using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
#if !NETFRAMEWORK
using System.Net.Http;
#endif

internal static class DesktopProxy
{
    internal const string Channel = "desktop-proxy";
    internal const string FileName = "network-proxy";
    internal static string ActiveAddress { get; private set; } = "";

    internal static string Normalize(string input)
    {
        var value = input.Trim();
        if (value.Length == 0) return "";
        if (value.Length > 320 ||
            !Regex.IsMatch(value, @"\Ahttp://([a-z0-9.-]+|\[[0-9a-f:.]+\])(:[0-9]{1,5})?/?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant) ||
            !Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            (uri.HostNameType != UriHostNameType.Dns && uri.HostNameType != UriHostNameType.IPv4 && uri.HostNameType != UriHostNameType.IPv6) ||
            uri.Port < 1)
        {
            throw new ArgumentException("Invalid HTTP proxy address.");
        }
        return "http://" + uri.Host + ":" + uri.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    internal static void Activate(string address)
    {
        ActiveAddress = Normalize(address);
        if (ActiveAddress.Length == 0) return;
        var proxy = new WebProxy(new Uri(ActiveAddress), false, new[] { @"^https?://(?:[^/:]+\.)?localhost\.?(?::[0-9]+)?$" });
#if NETFRAMEWORK
        WebRequest.DefaultWebProxy = proxy;
#else
        HttpClient.DefaultProxy = proxy;
#endif
    }

    internal static void ApplyPluginEnvironment(IDictionary<string, string?> environment)
    {
        if (ActiveAddress.Length == 0) return;
        foreach (var name in new List<string>(environment.Keys))
        {
            if (name.Equals("HTTP_PROXY", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("HTTPS_PROXY", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("ALL_PROXY", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("NO_PROXY", StringComparison.OrdinalIgnoreCase))
            {
                environment.Remove(name);
            }
            else if (name.Equals("ZLIB_PROXY", StringComparison.OrdinalIgnoreCase))
            {
                environment[name] = ActiveAddress;
            }
        }
        var caseSensitive = Environment.OSVersion.Platform != PlatformID.Win32NT;
        foreach (var name in new[] { "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY" })
        {
            environment[name] = ActiveAddress;
            if (caseSensitive) environment[name.ToLowerInvariant()] = ActiveAddress;
        }
        const string loopback = "localhost,.localhost,127.0.0.1,::1";
        environment["NO_PROXY"] = loopback;
        if (caseSensitive) environment["no_proxy"] = loopback;
    }

#if NETFRAMEWORK
    internal static string Read(string path)
    {
        try { return Normalize(File.ReadAllText(path)); }
        catch (FileNotFoundException) { return ""; }
        catch (DirectoryNotFoundException) { return ""; }
    }

    internal static string Save(string path, string input)
    {
        var address = Normalize(input);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temporary, address);
            if (File.Exists(path)) File.Replace(temporary, path, null);
            else File.Move(temporary, path);
        }
        finally { File.Delete(temporary); }
        return address;
    }
#endif
}
