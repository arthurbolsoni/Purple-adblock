// F-47 (T-852): on a video on demand page, the page's requests to edge.ads.twitch.tv and amazon-adsystem.com are
// answered in the page (the reference script's shouldBlockVodAdRequest).
import { describe, expect, test } from "bun:test";
import { isVodAdRequest, isVodPage } from "../../../src/page/vod-ads";
import { createFetchHook } from "../../../src/page/fetch-hook";
import { installXhrHook } from "../../../src/page/xhr-hook";

const AMAZON = "https://aax.amazon-adsystem.com/e/dtb/bid?src=600";
const EDGE = "https://edge.ads.twitch.tv/ads?bp=midroll";

describe("isVodAdRequest", () => {
  test("video on demand paths: /videos/<id> and /<channel>/v/<id>", () => {
    expect(isVodPage("/videos/2345678901")).toBe(true);
    expect(isVodPage("/channel-a/v/2345678901")).toBe(true);
    expect(isVodPage("/channel-a")).toBe(false);
    expect(isVodPage("/directory/category/just-chatting/videos")).toBe(false);
    expect(isVodPage("/channel-a/videos")).toBe(false);
  });

  test("an ad host on a video on demand page: blocked; elsewhere, another host, or the host in the query: not", () => {
    expect(isVodAdRequest(AMAZON, "/videos/2345678901")).toBe(true);
    expect(isVodAdRequest("https://amazon-adsystem.com/x", "/videos/1")).toBe(true);
    expect(isVodAdRequest(EDGE, "/channel-a/v/1")).toBe(true);
    expect(isVodAdRequest(AMAZON, "/channel-a")).toBe(false);
    expect(isVodAdRequest("https://usher.ttvnw.net/vod/1.m3u8", "/videos/1")).toBe(false);
    expect(isVodAdRequest("https://example.com/t?r=aax.amazon-adsystem.com", "/videos/1")).toBe(false);
    expect(isVodAdRequest("https://amazon-adsystem.com.example.com/", "/videos/1")).toBe(false);
    expect(isVodAdRequest("not a url ::", "/videos/1")).toBe(false);
  });
});

describe("the page hooks with blockAd", () => {
  test("fetch: a blocked request never reaches the network and gets an empty 200; the others go", async () => {
    const reached: string[] = [];
    const original = async (input: any) => (reached.push(String(input)), new Response("network"));
    const blocked: string[] = [];
    const hooked = createFetchHook(original as any, {
      onIntegrity: () => {},
      blockCsai: () => false,
      blockAd: (url) => isVodAdRequest(url, "/videos/1"),
      onAdBlocked: (url) => blocked.push(url),
    });
    const answer = await hooked(AMAZON);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("");
    expect(await (await hooked("https://gql.twitch.tv/gql", { method: "POST", body: "{}" })).text()).toBe("network");
    expect(reached).toEqual(["https://gql.twitch.tv/gql"]);
    expect(blocked).toEqual([AMAZON]);
  });

  test("fetch: a blockAd that throws lets the request go", async () => {
    const hooked = createFetchHook((async () => new Response("network")) as any, { onIntegrity: () => {}, blockAd: () => { throw new Error("x"); } });
    expect(await (await hooked(AMAZON)).text()).toBe("network");
  });

  test("XHR: a blocked request is answered empty without network; the others are sent", async () => {
    const sent: string[] = [];
    class Xhr extends EventTarget {
      private url = "";
      onload: any = null;
      open(_method: string, url: string) {
        this.url = url;
      }
      send() {
        sent.push(this.url);
      }
    }
    const blocked: string[] = [];
    installXhrHook(Xhr as any, () => false, () => {}, undefined, { block: (url) => isVodAdRequest(url, "/videos/1"), onBlocked: (url) => blocked.push(url) });
    const ad: any = new Xhr();
    ad.open("GET", AMAZON);
    const loaded = new Promise((resolve) => ad.addEventListener("load", resolve));
    ad.send();
    await loaded;
    expect(ad.status).toBe(200);
    expect(ad.responseText).toBe("");
    const other: any = new Xhr();
    other.open("GET", "https://gql.twitch.tv/gql");
    other.send();
    expect(sent).toEqual(["https://gql.twitch.tv/gql"]);
    expect(blocked).toEqual([AMAZON]);
  });
});
