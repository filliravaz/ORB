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

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

# Npgsql probes for GSSAPI; without this it logs "Cannot load library libgssapi_krb5.so.2".
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgssapi-krb5-2 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/publish .
COPY LICENSE server/THIRD-PARTY-NOTICES.txt ./
RUN mkdir -p /app/recordings

ENV ASPNETCORE_ENVIRONMENT=Production
ENV Recording__StoragePath=/app/recordings

EXPOSE 8080 5001
ENTRYPOINT ["dotnet", "Orb.Server.dll"]
