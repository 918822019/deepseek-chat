using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

internal static class DataFishBank
{
    internal const string Route = "/api/civil-service/shiye";
    private static readonly HttpClient Client = new HttpClient(new HttpClientHandler {
        AllowAutoRedirect = false, UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
    }) { Timeout = TimeSpan.FromSeconds(15), MaxResponseContentBufferSize = 1024 * 1024 };

    internal static async Task<HttpResponseMessage> Read(string? category, string? key, CancellationToken cancel)
    {
        if (category != "zhice" && category != "gongji") throw new ArgumentException("Invalid subject");
        if (key == null || !Regex.IsMatch(key, @"\A[!-~]{1,512}\z"))
            throw new ArgumentException("Invalid credential");
        var url = "https://www.shujuyu.cn/v1/api/shiye/random?count=10&with_answer=true&has_image=false&lang=zh&category=" + category;
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        return await Client.SendAsync(request, cancel).ConfigureAwait(false);
    }
}
