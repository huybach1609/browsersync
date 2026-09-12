# Stage 1: Build
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src

COPY ["BrowserSync.Backend.csproj", "./"]
RUN dotnet restore "BrowserSync.Backend.csproj"

COPY . .
RUN dotnet publish "BrowserSync.Backend.csproj" -c Release -o /app/publish /p:UseAppHost=false

# Stage 2: Runtime
FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS final
WORKDIR /app

# Create directory for SQLite persistent database
RUN mkdir -p /app/data

ENV ASPNETCORE_URLS=http://+:5000
ENV ConnectionStrings__DefaultConnection="Data Source=/app/data/browsersync.db"
ENV DOTNET_RUNNING_IN_CONTAINER=true

COPY --from=build /app/publish .

VOLUME /app/data
EXPOSE 5000

ENTRYPOINT ["dotnet", "BrowserSync.Backend.dll"]
