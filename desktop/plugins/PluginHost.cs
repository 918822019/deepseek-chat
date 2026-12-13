using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

internal sealed class PluginHost
{
    internal const string Channel = "workspace-plugins";
    private const int MaxResultBytes = 256 * 1024;
    private sealed class Session
    {
        internal readonly CancellationTokenSource Lifetime = new();
        internal readonly SemaphoreSlim Gate = new(1, 1);
        internal readonly HashSet<string> Tools = new(StringComparer.Ordinal);
        internal McpClient? Client;
        internal string? Token;
    }

    private readonly ConcurrentDictionary<Guid, Session> sessions = new();
    private readonly ConcurrentDictionary<Guid, CancellationTokenSource> requests = new();
    private readonly CancellationTokenSource lifetime = new();

    private sealed class Failure : Exception
    {
        internal readonly string Code;
        internal Failure(string code, string? detail = null) : base(detail ?? "") { Code = code; }
    }

    internal async Task<string> HandleAsync(Guid id, string action, string payload)
    {
        var reply = new JsonObject { ["id"] = id.ToString("D"), ["channel"] = Channel };
        Session? session = null;
        try
        {
            if (payload.Length > 512 * 1024) throw new Failure("invalid");
            using var json = JsonDocument.Parse(payload);
            var data = json.RootElement;
            if (action == "cancel")
            {
                if (requests.TryGetValue(Guid.Parse(Required(data, "request")), out var running))
                    TryCancel(running);
            }
            else
            {
                var key = Guid.Parse(Required(data, "pluginId"));
                if (action == "disconnect")
                {
                    if (sessions.TryRemove(key, out var removed)) await CloseAsync(removed).ConfigureAwait(false);
                }
                else
                {
                    Session? previous = null;
                    if (action == "connect")
                    {
                        session = new Session();
                        if (!sessions.TryAdd(key, session) &&
                            (!sessions.TryGetValue(key, out previous) || !sessions.TryUpdate(key, session, previous)))
                            throw new Failure("busy");
                    }
                    else if (action != "call" || !sessions.TryGetValue(key, out session)) throw new Failure("offline");
                    using var cancel = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token, session.Lifetime.Token);
                    cancel.CancelAfter(TimeSpan.FromSeconds(action == "connect" ? 45 : 120));
                    if (!requests.TryAdd(id, cancel)) throw new Failure("busy");
                    try
                    {
                        if (previous != null) await CloseAsync(previous).ConfigureAwait(false);
                        await session.Gate.WaitAsync(cancel.Token).ConfigureAwait(false);
                        try
                        {
                            reply["value"] = action == "connect"
                                ? await ConnectAsync(session, data, cancel.Token).ConfigureAwait(false)
                                : await CallAsync(session, data, cancel.Token).ConfigureAwait(false);
                        }
                        finally { session.Gate.Release(); }
                    }
                    catch
                    {
                        if (action == "connect" && ((ICollection<KeyValuePair<Guid, Session>>)sessions)
                            .Remove(new KeyValuePair<Guid, Session>(key, session)))
                            await CloseAsync(session).ConfigureAwait(false);
                        throw;
                    }
                    finally { requests.TryRemove(id, out _); }
                }
            }
        }
        catch (Exception e)
        {
            var code = e is Failure f ? f.Code : e is OperationCanceledException ? "cancelled" :
                e is HttpRequestException || e is System.ComponentModel.Win32Exception ? "connection" : "failed";
            reply["error"] = code;
            var detail = e is Failure || e is ModelContextProtocol.McpException || code == "connection" ? e.Message : "";
            if (!string.IsNullOrEmpty(session?.Token)) detail = detail.Replace(session!.Token!, "••••");
            if (detail.Length > 0) reply["detail"] = detail.Substring(0, Math.Min(detail.Length, 500));
        }
        return JsonSerializer.Serialize(reply, PluginJson.Default.JsonObject);
    }

    private static string Required(JsonElement data, string name) =>
        data.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString())
            ? v.GetString()! : throw new Failure("invalid");

    private static async Task<JsonNode> ConnectAsync(Session session, JsonElement data, CancellationToken token)
    {
        IClientTransport transport;
        if (Required(data, "kind") == "http")
        {
            var address = new Uri(Required(data, "endpoint"), UriKind.Absolute);
            if (!(address.Scheme == "https" || address.Scheme == "http" && address.IsLoopback)
                || address.UserInfo.Length != 0 || address.Fragment.Length != 0) throw new Failure("invalid");
            var bearer = data.TryGetProperty("token", out var field) ? field.GetString() : null;
            if (bearer?.IndexOfAny(new[] { '\r', '\n' }) >= 0) throw new Failure("invalid");
            session.Token = bearer;
            var options = new HttpClientTransportOptions {
                Endpoint = address, TransportMode = HttpTransportMode.StreamableHttp,
                EnableStandaloneGetStream = false, OAuth = null,
                AdditionalHeaders = string.IsNullOrEmpty(bearer) ? null : new Dictionary<string, string> { ["Authorization"] = "Bearer " + bearer }
            };
            var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout.InfiniteTimeSpan };
            transport = new HttpClientTransport(options, http, ownsHttpClient: true);
        }
        else if (Required(data, "kind") == "stdio")
        {
            var command = Required(data, "command");
            var args = data.GetProperty("args").EnumerateArray().Select(v => v.GetString() ?? throw new Failure("invalid")).ToArray();
            if (args.Length > 96 || command.IndexOf('\0') >= 0 || args.Any(a => a.IndexOf('\0') >= 0)) throw new Failure("invalid");
            var env = new Dictionary<string, string?>();
            foreach (var name in new[] { "PATH", "HOME", "USERPROFILE", "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR", "APPDATA", "LOCALAPPDATA", "LANG" })
                if (Environment.GetEnvironmentVariable(name) is string value) env[name] = value;
            if (data.TryGetProperty("environment", out var variables))
            {
                if (variables.ValueKind != JsonValueKind.Object) throw new Failure("invalid");
                var count = 0;
                foreach (var field in variables.EnumerateObject())
                {
                    if (++count > 64 || field.Name.Length == 0 || field.Name.IndexOfAny(new[] { '=', '\0' }) >= 0 ||
                        field.Value.ValueKind != JsonValueKind.String || field.Value.GetString()!.IndexOf('\0') >= 0)
                        throw new Failure("invalid");
                    env[field.Name] = field.Value.GetString();
                }
            }
            DesktopProxy.ApplyPluginEnvironment(env);
            transport = new StdioClientTransport(new StdioClientTransportOptions {
                Command = command, Arguments = args, InheritEnvironmentVariables = false, EnvironmentVariables = env
            });
        }
        else throw new Failure("invalid");

        session.Client = await McpClient.CreateAsync(transport, new McpClientOptions {
            ClientInfo = new Implementation { Name = "desktop-workspace", Version = "0.7.8" }
        }, cancellationToken: token).ConfigureAwait(false);
        var list = new JsonArray();
        if (session.Client.ServerCapabilities?.Tools != null)
        {
            var tools = await session.Client.ListToolsAsync(cancellationToken: token).ConfigureAwait(false);
            foreach (var item in tools)
            {
                var tool = item.ProtocolTool;
                if (!session.Tools.Add(tool.Name)) continue;
                list.Add((JsonNode)new JsonObject { ["name"] = tool.Name, ["title"] = tool.Title, ["description"] = tool.Description,
                    ["readOnly"] = tool.Annotations?.ReadOnlyHint, ["destructive"] = tool.Annotations?.DestructiveHint,
                    ["inputSchema"] = JsonNode.Parse(tool.InputSchema.GetRawText()) });
            }
        }
        return new JsonObject { ["server"] = session.Client.ServerInfo?.Name, ["tools"] = list };
    }

    private static async Task<JsonNode> CallAsync(Session session, JsonElement data, CancellationToken token)
    {
        var name = Required(data, "tool");
        if (session.Client == null || !session.Tools.Contains(name)) throw new Failure("offline");
        var args = data.GetProperty("arguments").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.Clone(), StringComparer.Ordinal);
        var result = await session.Client.CallToolAsync(new CallToolRequestParams { Name = name, Arguments = args }, token).ConfigureAwait(false);
        var parts = new List<string>();
        foreach (var block in result.Content)
        {
            if (block is TextContentBlock text) parts.Add(text.Text);
            else if (block is EmbeddedResourceBlock embedded && embedded.Resource is TextResourceContents resource) parts.Add(resource.Text);
            else if (block is ResourceLinkBlock link) parts.Add(link.Name + "\n" + link.Uri);
        }
        if (result.IsError == true) throw new Failure("tool", string.Join("\n", parts));
        if (result.StructuredContent is JsonElement structured)
        {
            var json = structured.GetRawText();
            if (!parts.Any(p => p.Trim() == json)) parts.Add(json);
        }
        var content = string.Join("\n\n", parts).Trim();
        if (content.Length == 0) throw new Failure("noText");
        if (Encoding.UTF8.GetByteCount(content) > MaxResultBytes) throw new Failure("tooLarge");
        return new JsonObject { ["text"] = content };
    }

    private static void TryCancel(CancellationTokenSource source)
    {
        try { source.Cancel(); } catch (ObjectDisposedException) { }
    }

    private static async Task CloseAsync(Session session)
    {
        TryCancel(session.Lifetime);
        await session.Gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (session.Client != null) await session.Client.DisposeAsync().ConfigureAwait(false);
        }
        finally { session.Gate.Release(); }
    }

    internal async Task ShutdownAsync()
    {
        TryCancel(lifetime);
        var closing = new List<Task>();
        foreach (var id in sessions.Keys)
            if (sessions.TryRemove(id, out var session)) closing.Add(CloseAsync(session));
        await Task.WhenAll(closing).ConfigureAwait(false);
    }
}

[JsonSerializable(typeof(JsonObject))]
internal partial class PluginJson : JsonSerializerContext { }
