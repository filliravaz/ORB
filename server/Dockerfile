# Build from repository root:
#   docker build -f server/Dockerfile -t orb-server .

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY proto/ proto/
COPY server/src/Orb.Server/Orb.Server.csproj server/src/Orb.Server/
RUN dotnet restore server/src/Orb.Server/Orb.Server.csproj

ARG ORB_VERSION=dev
COPY server/src/Orb.Server/ server/src/Orb.Server/
RUN dotnet publish server/src/Orb.Server/Orb.Server.csproj -c Release -o /app/publish /p:UseAppHost=false /p:InformationalVersion=$ORB_VERSION /p:IncludeSourceRevisionInInformationalVersion=false
RUN mkdir -p /app/recordings /app/settings

# Ubuntu Chiseled (distroless) runtime: no shell, apt, dpkg, gnupg, systemd, etc.
# Runs as non-root user `app` (UID/GID 1654, home /home/app).
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra AS runtime
WORKDIR /app

COPY --from=build /app/publish .
COPY LICENSE server/THIRD-PARTY-NOTICES.txt ./
COPY --from=build --chown=1654:1654 /app/recordings /app/recordings
COPY --from=build --chown=1654:1654 /app/settings /app/settings

USER $APP_UID

ENV ASPNETCORE_ENVIRONMENT=Production
ENV Recording__StoragePath=/app/recordings

EXPOSE 8080 5001
ENTRYPOINT ["dotnet", "Orb.Server.dll"]
