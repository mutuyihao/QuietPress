import { describe, expect, it } from "vitest";
import { validateSameOriginRequest } from "@/lib/csrf";

describe("standalone HTTP authority", () => {
  it("allows a submitted form at the loopback address used by its browser", () => {
    const request = new Request("http://localhost:3000/api/install", {
      method: "POST",
      headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
    });
    expect(validateSameOriginRequest(request)).toBeNull();
  });
  it("requires the origin to match the addressed HTTP host", () => {
    const request = new Request("http://localhost:3000/api/install", {
      method: "POST",
      headers: { host: "blog.example", origin: "https://different.example" },
    });
    expect(validateSameOriginRequest(request)?.status).toBe(403);
  });
});
