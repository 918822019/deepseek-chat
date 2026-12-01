using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class CloudflareImages : IDisposable
{
    internal const string Channel = "cloudflare-images";
    private const string Model = "@cf/black-forest-labs/flux-1-schnell";
    private const string Api = "https://api.cloudflare.com/client/v4/accounts/";
    private const int MaxJpegBytes = 4 * 1024 * 1024;
    private static readonly Regex AccountId = new Regex(@"\A[0-9a-fA-F]{32}\z");
    private static readonly Regex ApiToken = new Regex(@"\A[A-Za-z0-9_-]{32,200}\z");

    private readonly ModelSettingsStore settings;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 6 * 1024 * 1024 };
    private readonly HttpClient http = new HttpClient(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
    }) { MaxResponseContentBufferSize = 6 * 1024 * 1024 };
    private CancellationTokenSource? pending;
    private Guid pendingId;

    internal CloudflareImages(ModelSettingsStore settings) => this.settings = settings;

    internal async Task<object?> Handle(Guid id, string? action, string? accountId, string? apiToken, string? prompt)
    {
        if (action == "cancel")
        {
            if (pendingId == id) pending?.Cancel();
            return null;
        }

        try
        {
            if (action == "status") return Result(id, Describe(Load()));
            if (action != "configure" && action != "generate") throw new Failure("imageGenerationFailed");
            if (pending is not null) throw new Failure("imageBusy");

            using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(action == "configure" ? 15 : 65));
            pending = cancellation;
            pendingId = id;
            try
            {
                var value = action == "configure"
                    ? await Configure(accountId, apiToken, cancellation.Token)
                    : await Generate(prompt, cancellation.Token);
                return Result(id, value);
            }
            finally
            {
                pending = null;
            }
        }
        catch (Failure failure) { return Error(id, failure.Code); }
        catch (OperationCanceledException) { return Error(id, "imageTimeout"); }
        catch (HttpRequestException) { return Error(id, "imageNetwork"); }
        catch (IOException) { return Error(id, "imageStorage"); }
        catch (UnauthorizedAccessException) { return Error(id, "imageStorage"); }
        catch (CryptographicException) { return Error(id, "imageStorage"); }
        catch (Exception) { return Error(id, "imageGenerationFailed"); }
    }

    private async Task<object> Configure(string? accountId, string? token, CancellationToken cancellation)
    {
        accountId = accountId?.Trim().ToLowerInvariant();
        token = token?.Trim();
        if (accountId is null || token is null || !AccountId.IsMatch(accountId) || !ApiToken.IsMatch(token))
            throw new Failure("imageConnectionInvalid");

        var connection = new Connection { AccountId = accountId, Token = token };
        using var request = Request(connection, HttpMethod.Get, "/ai/models/search?search=flux-1-schnell");
        using var response = await http.SendAsync(request, cancellation);
        var envelope = await ReadEnvelope(response);
        CheckResponse(response, envelope);
        if (envelope?.Result is not System.Collections.IEnumerable models ||
            !models.Cast<object>().OfType<System.Collections.Generic.Dictionary<string, object>>()
                .Any(model => model.TryGetValue("name", out var name) && name as string == Model))
            throw new Failure("imageModelUnavailable");

        cancellation.ThrowIfCancellationRequested();
        settings.CloudflareImageSettings(json.Serialize(connection));
        return Describe(connection);
    }

    private async Task<object> Generate(string? prompt, CancellationToken cancellation)
    {
        prompt = prompt?.Trim();
        if (string.IsNullOrEmpty(prompt) || prompt!.Length > 2048) throw new Failure("imagePromptInvalid");
        var connection = Load() ?? throw new Failure("imageConnectionRequired");
        using var request = Request(connection, HttpMethod.Post, "/ai/run/" + Model);
        request.Content = new StringContent(json.Serialize(new { prompt, steps = 4 }), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request, cancellation);

        string jpegBase64;
        byte[] jpeg;
        if (response.IsSuccessStatusCode && response.Content.Headers.ContentType?.MediaType == "image/jpeg")
        {
            jpeg = await response.Content.ReadAsByteArrayAsync();
            jpegBase64 = Convert.ToBase64String(jpeg);
        }
        else
        {
            var envelope = await ReadEnvelope(response);
            CheckResponse(response, envelope);
            if (envelope?.Result is not System.Collections.Generic.Dictionary<string, object> result ||
                !result.TryGetValue("image", out var image) || image is not string data)
                throw new Failure("imageResponseInvalid");
            jpegBase64 = data;
            try { jpeg = Convert.FromBase64String(data); }
            catch (FormatException) { throw new Failure("imageResponseInvalid"); }
        }
        if (jpeg.Length < 3 || jpeg.Length > MaxJpegBytes || jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[2] != 0xff)
            throw new Failure("imageResponseInvalid");
        cancellation.ThrowIfCancellationRequested();
        return new { jpeg = jpegBase64 };
    }

    private Connection? Load()
    {
        var value = settings.CloudflareImageSettings();
        if (string.IsNullOrEmpty(value)) return null;
        var connection = json.Deserialize<Connection>(value);
        if (connection?.AccountId is not string account || connection.Token is not string token ||
            !AccountId.IsMatch(account) || !ApiToken.IsMatch(token))
            throw new Failure("imageStorage");
        return connection;
    }

    private static HttpRequestMessage Request(Connection connection, HttpMethod method, string route)
    {
        var request = new HttpRequestMessage(method, Api + connection.AccountId + route);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", connection.Token);
        return request;
    }

    private async Task<Envelope?> ReadEnvelope(HttpResponseMessage response)
    {
        if (response.Content.Headers.ContentType?.MediaType != "application/json") return null;
        var content = await response.Content.ReadAsStringAsync();
        try { return json.Deserialize<Envelope>(content); }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static void CheckResponse(HttpResponseMessage response, Envelope? envelope)
    {
        if (response.IsSuccessStatusCode && envelope?.Success == true) return;
        var code = envelope?.Errors?.FirstOrDefault()?.Code;
        var failure = code switch
        {
            3036 => "imageQuota",
            5035 or 5007 or 3042 or 5028 => "imageModelUnavailable",
            _ => (int)response.StatusCode switch
            {
                401 or 403 => "imageUnauthorized",
                404 or 410 => "imageModelUnavailable",
                408 or 504 => "imageTimeout",
                429 or 503 => "imageCapacity",
                _ => response.IsSuccessStatusCode ? "imageResponseInvalid" : "imageGenerationFailed",
            },
        };
        throw new Failure(failure);
    }

    private static object Describe(Connection? connection) => new { accountId = connection?.AccountId };
    private static object Result(Guid id, object value) => new { id, channel = Channel, value };
    private static object Error(Guid id, string error) => new { id, channel = Channel, error };

    public void Dispose()
    {
        pending?.Cancel();
        http.Dispose();
    }

    public sealed class Connection
    {
        public string? AccountId { get; set; }
        public string? Token { get; set; }
    }

    public sealed class Envelope
    {
        public bool Success { get; set; }
        public object? Result { get; set; }
        public ApiError[]? Errors { get; set; }
    }

    public sealed class ApiError
    {
        public int Code { get; set; }
    }

    private sealed class Failure : Exception
    {
        internal Failure(string code) => Code = code;
        internal string Code { get; }
    }
}
