import test from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress, resolvePublicHost, fetchPublicHtml, extractWebsiteSignals } from "../src/safe-website.mjs";

test("public address filter rejects private, loopback and link-local ranges", () => {
  for (const address of ["127.0.0.1","10.1.2.3","172.16.0.1","192.168.1.1","169.254.1.1","::1","fc00::1","fe80::1","2001:db8::1"]) {
    assert.equal(isPublicAddress(address),false,address);
  }
  assert.equal(isPublicAddress("8.8.8.8"),true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"),true);
});

test("DNS result is rejected if any answer is non-public", async () => {
  const resolver = async () => [{address:"8.8.8.8",family:4},{address:"127.0.0.1",family:4}];
  await assert.rejects(resolvePublicHost("example.test",resolver),/non-public/i);
});

test("public DNS result can be pinned for the HTTPS connection", async () => {
  const resolver = async () => [{address:"8.8.8.8",family:4}];
  assert.deepEqual(await resolvePublicHost("example.test",resolver),{address:"8.8.8.8",family:4});
});

test("HTTP and private-literal website URLs are rejected before a request", async () => {
  await assert.rejects(fetchPublicHtml("http://example.com"),/HTTPS/i);
  await assert.rejects(fetchPublicHtml("https://127.0.0.1"),/non-public/i);
});

test("website signals extract page structure and same-origin links only", () => {
  const html = `<html><head><title>Sample</title><meta name="description" content="A test site"></head>
    <body><h1>Welcome</h1><h2>Products</h2><a href="/about">About us</a>
    <a href="https://outside.example/path">External</a><img src="/hero.png">
    <form action="/login" method="post"></form></body></html>`;
  const result = extractWebsiteSignals(html,"https://example.com/");
  assert.equal(result.title,"Sample");
  assert.equal(result.description,"A test site");
  assert.deepEqual(result.headings,["Welcome","Products"]);
  assert.equal(result.links.length,1);
  assert.equal(result.links[0].label,"About us");
  assert.deepEqual(result.images,["https://example.com/hero.png"]);
  assert.deepEqual(result.forms,[{action:"https://example.com/login",method:"post"}]);
});
