import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOrbConnectUri,
  isVersionMismatch,
  resolvePublicGrpcAddress,
} from './config.ts';

const LOC = {
  protocol: 'https:',
  hostname: 'orb.example.com',
  origin: 'https://orb.example.com',
};

test('resolvePublicGrpcAddress falls back to current host and grpcPort when empty', () => {
  assert.equal(
    resolvePublicGrpcAddress('', 5001, LOC),
    'https://orb.example.com:5001',
  );
  assert.equal(
    resolvePublicGrpcAddress(null, 8443, LOC),
    'https://orb.example.com:8443',
  );
});

test('resolvePublicGrpcAddress preserves full URLs with port or path', () => {
  assert.equal(
    resolvePublicGrpcAddress('https://relay.example.com:8443/', 5001, LOC),
    'https://relay.example.com:8443',
  );
  assert.equal(
    resolvePublicGrpcAddress('https://relay.example.com/grpc/', 5001, LOC),
    'https://relay.example.com/grpc',
  );
  assert.equal(
    resolvePublicGrpcAddress('http://127.0.0.1:5001', 5001, LOC),
    'http://127.0.0.1:5001',
  );
  assert.equal(
    resolvePublicGrpcAddress('wss://relay.example.com/ws/relay/', 5001, LOC),
    'wss://relay.example.com/ws/relay',
  );
});

test('resolvePublicGrpcAddress expands bare ports and Nginx paths against current origin', () => {
  assert.equal(
    resolvePublicGrpcAddress(':9443', 5001, LOC),
    'https://orb.example.com:9443',
  );
  assert.equal(
    resolvePublicGrpcAddress('9443', 5001, LOC),
    'https://orb.example.com:9443',
  );
  assert.equal(
    resolvePublicGrpcAddress('/grpc', 5001, LOC),
    'https://orb.example.com/grpc',
  );
  assert.equal(
    resolvePublicGrpcAddress('/orb/grpc/', 5001, LOC),
    'https://orb.example.com/orb/grpc',
  );
});

test('resolvePublicGrpcAddress uses grpcTls scheme for direct ports when frontend is http', () => {
  const httpLoc = {
    protocol: 'http:',
    hostname: 'localhost',
    origin: 'http://localhost:5173',
  };
  assert.equal(
    resolvePublicGrpcAddress('', 5001, httpLoc, true),
    'https://localhost:5001',
  );
  assert.equal(
    resolvePublicGrpcAddress('', 5001, httpLoc, false),
    'http://localhost:5001',
  );
  assert.equal(
    resolvePublicGrpcAddress(':8443', 5001, httpLoc, true),
    'https://localhost:8443',
  );
  assert.equal(
    resolvePublicGrpcAddress('/grpc', 5001, httpLoc, true),
    'http://localhost:5173/grpc',
  );
});

test('resolvePublicGrpcAddress rejects protocol-relative URLs and prepends scheme to bare hosts', () => {
  assert.equal(
    resolvePublicGrpcAddress('//evil.example/grpc', 5001, LOC),
    'https://orb.example.com:5001',
  );
  assert.equal(
    resolvePublicGrpcAddress('relay.example.com/grpc', 5001, LOC),
    'https://relay.example.com/grpc',
  );
});

test('isVersionMismatch ignores dev/empty and strips leading v', () => {
  assert.equal(isVersionMismatch('dev', 'v0.1-alpha.7'), false);
  assert.equal(isVersionMismatch('v0.1-alpha.7', 'dev'), false);
  assert.equal(isVersionMismatch('v0.1-alpha.7', ''), false);
  assert.equal(isVersionMismatch('v0.1-alpha.7', '0.1-alpha.7'), false);
  assert.equal(isVersionMismatch('v0.1-alpha.7', 'v0.1-alpha.8'), true);
});

test('buildOrbConnectUri encodes server and token into an orb://connect URI', () => {
  assert.equal(
    buildOrbConnectUri('https://orb.example.com/grpc', 'orb_live_abc123'),
    'orb://connect?server=https%3A%2F%2Forb.example.com%2Fgrpc&token=orb_live_abc123',
  );
});
