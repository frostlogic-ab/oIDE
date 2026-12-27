import { describe, expect, it } from 'vitest';
import { overPlainHttp } from './plainHttp';

describe('overPlainHttp', () => {
  it.each([
    ['http://my-server:8080', true],
    ['http://192.168.1.20:8080', true],
    ['http://127.example.com', true],
    ['http://localhost.example.com', true],
    ['https://oide.example.com', false],
    ['http://localhost:8080', false],
    ['http://oide.localhost', false],
    ['http://127.0.0.1:8080', false],
    ['http://[::1]:8080', false],
  ])('%s: %s', (url, plain) => {
    expect(overPlainHttp(new URL(url))).toBe(plain);
  });
});
