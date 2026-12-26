import { CSP_CONTENT } from "@/src/shared/config/content-security-policy"

describe("production Content-Security-Policy", () => {
  it("loads images from this app only, so a document cannot contact another host", () => {
    expect(CSP_CONTENT.split("; ")).toContain("img-src 'self' data: blob:")
  })

  it("does not allow the Google Analytics loader", () => {
    expect(CSP_CONTENT).not.toContain("googletagmanager")
  })
})
