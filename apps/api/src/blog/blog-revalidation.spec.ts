import { BLOG_REVALIDATE_MAX_SLUGS, parseBlogRevalidateRequest, requestBlogRevalidation } from "@school/types";
import { BlogRevalidationService } from "./blog-revalidation";

describe("blog revalidation contract (FR10.9)", () => {
  describe("parseBlogRevalidateRequest", () => {
    it("accepts slugs and de-duplicates them", () => {
      expect(parseBlogRevalidateRequest({ slugs: ["sports-day", "sports-day", "open-day-2"] })).toEqual({
        slugs: ["sports-day", "open-day-2"],
      });
      expect(parseBlogRevalidateRequest({ slugs: [] })).toEqual({ slugs: [] });
    });

    it.each([
      ["no body", null],
      ["no slugs", {}],
      ["a path instead of a slug", { slugs: ["../admin"] }],
      ["an upper-case slug", { slugs: ["Sports-Day"] }],
      ["a non-string", { slugs: [1] }],
      ["too many slugs", { slugs: Array.from({ length: BLOG_REVALIDATE_MAX_SLUGS + 1 }, (_, i) => `s${i}`) }],
    ])("rejects %s", (_label, input) => {
      expect(parseBlogRevalidateRequest(input)).toBeNull();
    });
  });

  describe("requestBlogRevalidation", () => {
    it("skips quietly when the secret or web URL isn't set", async () => {
      const fetchImpl = jest.fn();
      await expect(requestBlogRevalidation({ webBaseUrl: "https://x", secret: "", slugs: ["a"], fetchImpl })).resolves.toEqual({
        ok: false,
        skipped: "not-configured",
      });
      await expect(requestBlogRevalidation({ webBaseUrl: undefined, secret: "s", slugs: ["a"], fetchImpl })).resolves.toEqual({
        ok: false,
        skipped: "not-configured",
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("posts the slugs with the secret as a bearer token", async () => {
      const fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200 });
      await expect(
        requestBlogRevalidation({ webBaseUrl: "https://school.example//", secret: "s3cret", slugs: ["a", "a", "b"], fetchImpl }),
      ).resolves.toEqual({ ok: true });
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe("https://school.example/api/revalidate");
      expect(init).toEqual(
        expect.objectContaining({ method: "POST", headers: expect.objectContaining({ Authorization: "Bearer s3cret" }) }),
      );
      expect(JSON.parse(init.body)).toEqual({ slugs: ["a", "b"] });
    });

    it("reports, never throws, on an HTTP error or a network failure", async () => {
      const http = jest.fn().mockResolvedValue({ ok: false, status: 401 });
      await expect(requestBlogRevalidation({ webBaseUrl: "https://x", secret: "s", slugs: ["a"], fetchImpl: http })).resolves.toEqual({
        ok: false,
        status: 401,
        error: "HTTP 401",
      });
      const down = jest.fn().mockRejectedValue(new Error("ECONNREFUSED"));
      await expect(requestBlogRevalidation({ webBaseUrl: "https://x", secret: "s", slugs: ["a"], fetchImpl: down })).resolves.toEqual({
        ok: false,
        error: "ECONNREFUSED",
      });
    });
  });

  describe("BlogRevalidationService", () => {
    it("does nothing for an empty slug list", () => {
      const service = new BlogRevalidationService({ get: jest.fn() } as never);
      const send = jest.spyOn(service, "send");
      service.revalidate([]);
      expect(send).not.toHaveBeenCalled();
    });

    it("warns once, not on every publish, when revalidation isn't configured", async () => {
      const service = new BlogRevalidationService({ get: () => undefined } as never);
      const warn = jest.spyOn((service as unknown as { logger: { warn: () => void } }).logger, "warn").mockImplementation();
      await service.send(["a"]);
      await service.send(["b"]);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
