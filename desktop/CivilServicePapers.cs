using System;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

internal static class CivilServicePapers
{
    internal const string Route = "/api/civil-service/papers";
    private static readonly HttpClient Client = new HttpClient(new HttpClientHandler {
        AllowAutoRedirect = false, UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
    }) { Timeout = TimeSpan.FromSeconds(15) };

    internal static async Task<byte[]> Read(string? subject, string? region, CancellationToken cancellation)
    {
        if ((subject != "行测" && subject != "申论" && subject != "公务员面试") ||
            region == null || !Regex.IsMatch(region, @"\A[\u3400-\u9fff]{1,8}\z"))
            throw new ArgumentException("Invalid paper filters");
        var url = "https://gwy.gkzhenti.cn/api/json?cls=" + Uri.EscapeDataString(subject!) +
            "&province=" + Uri.EscapeDataString(region);
        using var response = await Client.GetAsync(url, cancellation).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
    }
}
