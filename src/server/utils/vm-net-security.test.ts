import { jest } from "@jest/globals";
import {
  checkDestinationIPv4,
  isAuthorizedVmWsRequest,
  isPublicIPv4,
  resolveAndValidateHost,
} from "./vm-net-security.js";

describe("vm-net-security", () => {
  describe("isPublicIPv4", () => {
    it("allows public IPv4 addresses and rejects private/reserved ranges", () => {
      expect(isPublicIPv4("1.1.1.1")).toBe(true);
      expect(isPublicIPv4("8.8.8.8")).toBe(true);
      expect(isPublicIPv4("151.101.1.69")).toBe(true);

      expect(isPublicIPv4("0.0.0.0")).toBe(false);
      expect(isPublicIPv4("10.0.0.1")).toBe(false);
      expect(isPublicIPv4("100.64.0.1")).toBe(false);
      expect(isPublicIPv4("127.0.0.1")).toBe(false);
      expect(isPublicIPv4("169.254.169.254")).toBe(false);
      expect(isPublicIPv4("172.16.0.1")).toBe(false);
      expect(isPublicIPv4("192.168.1.1")).toBe(false);
      expect(isPublicIPv4("198.18.0.1")).toBe(false);
      expect(isPublicIPv4("224.0.0.1")).toBe(false);
      expect(isPublicIPv4("not-an-ip")).toBe(false);
    });
  });

  describe("checkDestinationIPv4", () => {
    it("blocks non-public and host-owned addresses unless allowPrivateProxy is true", () => {
      expect(
        checkDestinationIPv4("127.0.0.1", {
          allowPrivateProxy: false,
          isOwnAddress: () => false,
        }),
      ).toMatch(/private|loopback/);

      expect(
        checkDestinationIPv4("203.0.113.5", {
          allowPrivateProxy: false,
          isOwnAddress: (ip) => ip === "203.0.113.5",
        }),
      ).toMatch(/host-local/);

      expect(
        checkDestinationIPv4("127.0.0.1", {
          allowPrivateProxy: true,
          ownPort: 8888,
          port: 8888,
          isOwnAddress: () => true,
        }),
      ).toMatch(/local server port/);

      expect(
        checkDestinationIPv4("127.0.0.1", {
          allowPrivateProxy: true,
          ownPort: 8888,
          port: 9000,
          isOwnAddress: () => true,
        }),
      ).toBeNull();
    });
  });

  describe("resolveAndValidateHost", () => {
    it("blocks DNS names that resolve to private/loopback IPs (DNS rebinding guard)", async () => {
      await expect(
        resolveAndValidateHost("rebind.example", {
          allowPrivateProxy: false,
          isOwnAddress: () => false,
          lookupFn: jest.fn(async () => [{ address: "127.0.0.1" }]),
        }),
      ).rejects.toMatchObject({ code: "EBLOCKED" });

      await expect(
        resolveAndValidateHost("metadata.example", {
          allowPrivateProxy: false,
          isOwnAddress: () => false,
          lookupFn: jest.fn(async () => [
            { address: "1.1.1.1" },
            { address: "169.254.169.254" },
          ]),
        }),
      ).rejects.toMatchObject({ code: "EBLOCKED" });
    });

    it("maps ENOTFOUND cleanly and returns validated public IP", async () => {
      await expect(
        resolveAndValidateHost("missing.invalid", {
          lookupFn: jest.fn(async () => {
            throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
          }),
        }),
      ).rejects.toMatchObject({ code: "ENOTFOUND" });

      await expect(
        resolveAndValidateHost("dl-cdn.alpinelinux.org", {
          isOwnAddress: () => false,
          lookupFn: jest.fn(async () => [{ address: "151.101.2.132" }]),
        }),
      ).resolves.toEqual({
        address: "151.101.2.132",
        addresses: ["151.101.2.132"],
      });
    });
  });

  describe("isAuthorizedVmWsRequest", () => {
    it("allows valid control token or trusted origin and rejects untrusted origins", () => {
      const tokenUrl = new URL("http://localhost:8888/ws/wisp?token=secret123");
      expect(
        isAuthorizedVmWsRequest(
          { headers: { host: "localhost:8888" } } as any,
          tokenUrl,
          { token: "secret123" },
        ),
      ).toBe(true);

      const plainUrl = new URL("http://localhost:8888/ws/wisp");
      expect(
        isAuthorizedVmWsRequest(
          {
            headers: {
              host: "localhost:8888",
              origin: "http://localhost:8888",
            },
          } as any,
          plainUrl,
          { token: "secret123" },
        ),
      ).toBe(true);

      expect(
        isAuthorizedVmWsRequest(
          {
            headers: {
              host: "localhost:8888",
              origin: "https://evil.example",
            },
          } as any,
          plainUrl,
          { token: "secret123" },
        ),
      ).toBe(false);

      expect(
        isAuthorizedVmWsRequest(
          {
            headers: {
              host: "localhost:8888",
            },
          } as any,
          plainUrl,
          { token: "secret123" },
        ),
      ).toBe(false);
    });
  });
});
