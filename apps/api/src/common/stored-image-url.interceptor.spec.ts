import { of, lastValueFrom } from "rxjs";
import { emailLogoUrl, storedImageKey } from "@school/types";
import { StoredImageUrlInterceptor } from "./stored-image-url.interceptor";

const OLD_SIGNED = "https://x.storage.supabase.co/storage/v1/s3/bucket/school-logo/123-logo%20for%20flex%202.png?X-Amz-Expires=604800&X-Amz-Signature=abc";

describe("storedImageKey / emailLogoUrl", () => {
  it("accepts a key and recovers the key from an old signed URL, but leaves external or unexpected values alone", () => {
    expect(storedImageKey("school-logo/123-a.png")).toBe("school-logo/123-a.png");
    expect(storedImageKey(OLD_SIGNED)).toBe("school-logo/123-logo for flex 2.png");
    expect(storedImageKey("https://cdn.example.com/school-logo/a.png")).toBeNull();
    expect(storedImageKey("payment-proofs/secret.pdf")).toBeNull();
    expect(storedImageKey(null)).toBeNull();
  });

  it("links emails to the public logo route, versioned by upload", () => {
    expect(emailLogoUrl(OLD_SIGNED, "https://school.example/")).toBe("https://school.example/school-logo?v=123");
    expect(emailLogoUrl("https://cdn.example.com/a.png", "https://school.example")).toBe("https://cdn.example.com/a.png");
    expect(emailLogoUrl(null, "https://school.example")).toBeNull();
  });
});

describe("StoredImageUrlInterceptor", () => {
  it("signs nested image fields once per key and leaves everything else as is", async () => {
    const getSignedUrl = jest.fn(async (key: string) => `signed:${key}`);
    const interceptor = new StoredImageUrlInterceptor({ getSignedUrl } as never);
    const createdAt = new Date();
    const body = {
      data: [
        { createdAt, user: { avatarUrl: "student-photos/s1/1-a.jpg" } },
        { createdAt, user: { avatarUrl: null } },
        { createdAt, user: { avatarUrl: "https://cdn.example.com/a.png" } },
      ],
    };
    const run = (response: unknown) => lastValueFrom(interceptor.intercept({} as never, { handle: () => of(response) }));

    expect(await run(body)).toEqual({
      data: [
        { createdAt, user: { avatarUrl: "signed:student-photos/s1/1-a.jpg" } },
        { createdAt, user: { avatarUrl: null } },
        { createdAt, user: { avatarUrl: "https://cdn.example.com/a.png" } },
      ],
    });
    await run({ avatarUrl: "student-photos/s1/1-a.jpg" });
    expect(getSignedUrl).toHaveBeenCalledTimes(1);
  });
});
