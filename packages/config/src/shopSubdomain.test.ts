import { describe, expect, it } from "vitest";
import { RESERVED_SUBDOMAIN_LABELS, shopSubdomainHost, slugFromShopSubdomain } from "./shopSubdomain.js";

describe("shop subdomains", () => {
  it("a handle becomes its own name under getchairback.com, and back", () => {
    expect(shopSubdomainHost("drickcuttinup")).toBe("drickcuttinup.getchairback.com");
    expect(slugFromShopSubdomain("drickcuttinup.getchairback.com")).toBe("drickcuttinup");
    expect(shopSubdomainHost("Sharp-Line")).toBe("sharp-line.getchairback.com");
    expect(slugFromShopSubdomain("SHARP-LINE.getchairback.com:443")).toBe("sharp-line");
    expect(slugFromShopSubdomain("sharp-line.getchairback.com.")).toBe("sharp-line");
  });

  it("🔴 ChairBack's own names are never a shop", () => {
    for (const label of ["www", "api", "admin", "book", "s", "r", "mail", "mcp"]) {
      expect(RESERVED_SUBDOMAIN_LABELS.has(label), label).toBe(true);
      expect(shopSubdomainHost(label), label).toBeNull();
      expect(slugFromShopSubdomain(`${label}.getchairback.com`), label).toBeNull();
    }
  });

  it("anything that is not exactly <handle>.getchairback.com is not a shop subdomain", () => {
    for (const host of [
      "getchairback.com",
      "www.getchairback.com",
      "a.b.getchairback.com",
      "drickcuttinup.com",
      "drickcuttinup.getchairback.com.evil.com",
      "evilgetchairback.com",
      ".getchairback.com",
      "-bad.getchairback.com",
      "",
    ]) {
      expect(slugFromShopSubdomain(host), host).toBeNull();
    }
    expect(slugFromShopSubdomain(null)).toBeNull();
  });

  it("a handle that can't be a DNS label has no subdomain", () => {
    expect(shopSubdomainHost(null)).toBeNull();
    expect(shopSubdomainHost("")).toBeNull();
    expect(shopSubdomainHost("has space")).toBeNull();
    expect(shopSubdomainHost("dot.ted")).toBeNull();
    expect(shopSubdomainHost("-edge")).toBeNull();
  });

  it("the two directions agree for every usable handle", () => {
    for (const slug of ["ab1", "jordann-cutz", "x".repeat(40)]) {
      const host = shopSubdomainHost(slug);
      expect(host).not.toBeNull();
      expect(slugFromShopSubdomain(host)).toBe(slug);
    }
  });
});
