using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using BrowserSync.Backend.Models;
using Microsoft.IdentityModel.Tokens;

namespace BrowserSync.Backend.Services;

public class JwtService
{
    private readonly IConfiguration _config;

    public JwtService(IConfiguration config)
    {
        _config = config;
    }

    public string GenerateToken(User user)
    {
        var secretKey = _config["Jwt:Key"] ?? "BrowsersyncDefaultSecretKeyMustBe32CharsLongAtLeast!";
        var issuer = _config["Jwt:Issuer"] ?? "BrowserSync";
        var audience = _config["Jwt:Audience"] ?? "BrowserSyncClient";

        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secretKey));
        var creds = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);

        var claims = new[]
        {
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim(ClaimTypes.Name, user.Username),
            new Claim(JwtRegisteredClaimNames.Jti, Guid.NewGuid().ToString())
        };

        var token = new JwtSecurityToken(
            issuer: issuer,
            audience: audience,
            claims: claims,
            expires: DateTime.UtcNow.AddDays(90),
            signingCredentials: creds
        );

        return new JwtSecurityTokenHandler().WriteToken(token);
    }
}
