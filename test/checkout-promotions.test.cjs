const assert = require("node:assert/strict");
const { test } = require("node:test");
const { handler } = require("../netlify/functions/create-checkout-session");

const chayah = { productId: "sailing-to-chayah", format: "Hardcover", quantity: 1 };
const otherBook = { productId: "his-kingdom", format: "Paperback", quantity: 1 };

test("checkout discounts apply to original eligible prices", async (t) => {
  const key = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "test_key";
  t.after(() => {
    if (key === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = key;
  });

  let form;
  let subtotal;
  let checkoutRequests = 0;
  let promotionRestricted = false;
  let welcomeOffer = true;
  t.mock.method(global, "fetch", async (url, options) => {
    const request = new URL(url);
    if (request.pathname === "/v1/promotion_codes") {
      assert.ok(["WELCOME-TEST", "GENERAL-TEST"].includes(request.searchParams.get("code")));
      return Response.json({ data: [{
        id: "promo_test",
        promotion: { coupon: "coupon_test" },
        restrictions: { first_time_transaction: welcomeOffer },
      }] });
    }
    if (request.pathname === "/v1/coupons/coupon_test") {
      assert.equal(request.searchParams.get("expand[]"), "applies_to");
      return Response.json({
        valid: true,
        percent_off: 15,
        applies_to: promotionRestricted ? { products: ["prod_other"] } : null,
      });
    }
    assert.equal(request.pathname, "/v1/checkout/sessions");
    checkoutRequests += 1;
    form = new URLSearchParams(options.body);
    subtotal = 0;
    for (let index = 0; form.has(`line_items[${index}][quantity]`); index += 1) {
      const key = `line_items[${index}]`;
      assert.equal(form.has(`${key}[price_data][unit_amount_decimal]`), false);
      const price = form.get(`${key}[price_data][unit_amount]`);
      assert.match(price, /^\d+$/);
      subtotal += Number(price) * Number(form.get(`${key}[quantity]`));
    }
    const promo = form.get("discounts[0][promotion_code]");
    if (promo) assert.equal(promo, "promo_test");
    return Response.json({
      id: "cs_test",
      url: "https://checkout.stripe.com/test",
      amount_subtotal: subtotal,
      total_details: { amount_discount: promo ? Math.round(subtotal * 0.15) : 0 },
    });
  });

  const submit = (items, codes = {}) => handler({
    httpMethod: "POST",
    body: JSON.stringify({ items, ...codes }),
  });
  const christmas = { promoCodes: " chayahchristmas25 " };
  const both = { promoCodes: "WELCOME-TEST chayahchristmas25" };

  const noCode = await submit([chayah]);
  assert.equal(noCode.statusCode, 200, noCode.body);
  assert.equal(form.get("allow_promotion_codes"), "true");
  assert.equal(form.get("line_items[0][price_data][unit_amount]"), "2299");
  assert.equal((await submit([chayah, otherBook], christmas)).statusCode, 200);
  assert.equal(Number(form.get("line_items[0][price_data][unit_amount]")), 1724);
  assert.equal(form.get("line_items[1][price_data][unit_amount]"), "3200");
  assert.equal(form.has("allow_promotion_codes"), false);

  assert.equal((await submit([chayah], both)).statusCode, 200);
  assert.equal(subtotal - Math.round(subtotal * 0.15), 1379);
  assert.equal(form.has("allow_promotion_codes"), false);

  const twoHardcovers = { ...chayah, quantity: 2 };
  const roundedOrder = await submit([twoHardcovers], christmas);
  assert.equal(roundedOrder.statusCode, 200, roundedOrder.body);
  assert.equal(subtotal, 3449);
  assert.equal(form.get("line_items[0][price_data][unit_amount]"), "1724");
  assert.equal(form.get("line_items[1][price_data][unit_amount]"), "1725");
  assert.equal(form.get("line_items[0][quantity]"), "1");
  assert.equal(form.get("line_items[1][quantity]"), "1");
  assert.match(form.get("metadata[order_items]"), /^2 × /);

  const threePaperbacks = { ...chayah, format: "Paperback", quantity: 3 };
  const paperbackOrder = await submit([threePaperbacks], christmas);
  assert.equal(paperbackOrder.statusCode, 200, paperbackOrder.body);
  assert.equal(subtotal, 3598);

  const ebook = { ...chayah, format: "EBook", quantity: 3 };
  assert.equal((await submit([twoHardcovers, ebook, otherBook], both)).statusCode, 200);
  assert.equal(subtotal - Math.round(subtotal * 0.15), 6377);
  assert.equal(form.get("metadata[ebook_delivery_quantity]"), "1");

  promotionRestricted = true;
  assert.equal((await submit([chayah], both)).statusCode, 400);
  assert.equal((await submit([otherBook], christmas)).statusCode, 400);
  assert.equal((await submit([chayah], { christmasCode: "wrong" })).statusCode, 400);
  assert.equal((await submit([chayah], { promoCodes: "WELCOME-TEST GENERAL-TEST" })).statusCode, 400);
  assert.equal((await submit([chayah], { promoCodes: "CHAYAHCHRISTMAS25 CHAYAHCHRISTMAS25" })).statusCode, 400);

  welcomeOffer = false;
  assert.equal((await submit([chayah], { promoCodes: "GENERAL-TEST" })).statusCode, 200);
  assert.equal(form.get("discounts[0][promotion_code]"), "promo_test");
  assert.equal((await submit([chayah], { christmasCode: "CHAYAHCHRISTMAS25" })).statusCode, 200);
  assert.equal(checkoutRequests, 8);
});
