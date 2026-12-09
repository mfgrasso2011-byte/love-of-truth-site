const crypto = require("crypto");
const { URLSearchParams } = require("url");
const CHRISTMAS_CODE = "CHAYAHCHRISTMAS25";
const CHRISTMAS_PERCENT = 25;
const WELCOME_PERCENT = 15;
const CHAYAH_PRODUCT = "sailing-to-chayah";

const BOOKS = {
  "sailing-to-chayah": {
    name: "Sailing to Chayah: A Desperate Journey",
    formats: {
      Hardcover: { amount: 2299, requiresShipping: true, taxCode: "txcd_99999999" },
      Paperback: { amount: 1599, requiresShipping: true, taxCode: "txcd_99999999" },
      EBook: { amount: 499, requiresShipping: false, taxCode: "txcd_10302000" },
    },
  },
  "his-kingdom": {
    name: "His Kingdom Shall Never End",
    formats: {
      Paperback: { amount: 3200, requiresShipping: true, taxCode: "txcd_99999999" },
    },
  },
};

function getConfig() {
  const domain =
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    process.env.DOMAIN ||
    "http://localhost:3000";

  return {
    domain,
    stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
    resendApiKey: process.env.RESEND_API_KEY || "",
    orderFromEmail: process.env.ORDER_FROM_EMAIL || "",
    adminNotifyEmail: process.env.ADMIN_NOTIFY_EMAIL || "",
    contactToEmail: process.env.CONTACT_TO_EMAIL || "",
    bookfunnelEbookUrl: process.env.BOOKFUNNEL_EBOOK_URL || "",
    enableStripeTax: String(process.env.ENABLE_STRIPE_TAX || "true") === "true",
    shippingCountries: (process.env.SHIPPING_COUNTRIES || "US")
      .split(",")
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean),
  };
}

function response(statusCode, payload) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(payload),
  };
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function validateContactSubmission(payload) {
  const name = String(payload?.name || "").trim();
  const email = String(payload?.email || "").trim();
  const message = String(payload?.message || "").trim();

  if (!name) throw new Error("Please enter your name.");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please enter a valid email address.");
  }
  if (!message) throw new Error("Please enter a message.");
  if (name.length > 120) throw new Error("Name is too long.");
  if (email.length > 200) throw new Error("Email is too long.");
  if (message.length > 5000) throw new Error("Message is too long.");

  return { name, email, message };
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Cart is empty.");
  }

  return items.map((item) => {
    const book = Object.hasOwn(BOOKS, item?.productId) && BOOKS[item.productId];
    if (!book) {
      throw new Error("Invalid product.");
    }

    const format = Object.hasOwn(book.formats, item.format) && book.formats[item.format];
    if (!format) {
      throw new Error("Invalid format.");
    }

    const quantity = Math.max(1, Math.min(99, Number(item.quantity || 1)));
    if (!Number.isInteger(quantity)) throw new Error("Invalid quantity.");
    return {
      productId: item.productId,
      quantity,
      requiresShipping: format.requiresShipping,
      name: `${book.name} (${item.format})`,
      taxCode: format.taxCode,
      unitAmount: format.amount,
    };
  });
}

function buildFulfillmentSummary(items) {
  const hasPhysical = items.some((item) => item.requiresShipping);
  const hasStandaloneEbook = items.some((item) => item.name.endsWith("(EBook)"));
  const ebookDeliveryQuantity = hasPhysical || hasStandaloneEbook ? 1 : 0;
  const ebookDeliverySource = hasPhysical
    ? hasStandaloneEbook
      ? "bundle_and_ebook"
      : "bundle"
    : hasStandaloneEbook
      ? "ebook"
      : "none";

  return {
    ebookDeliveryQuantity,
    ebookDeliverySource,
  };
}

async function getStripePromotion(code, config, requiresWelcomeOffer) {
  const query = new URLSearchParams({ code, active: "true" });
  const { data } = await stripeRequest(`/v1/promotion_codes?${query}`, config);
  const promotion = data.find((entry) =>
    !entry.customer && !entry.customer_account &&
    (!requiresWelcomeOffer || entry.restrictions?.first_time_transaction)
  );
  if (!requiresWelcomeOffer) {
    if (promotion) return promotion.id;
    throw new Error("Enter a valid promo code.");
  }
  const coupon = promotion?.promotion?.coupon || promotion?.coupon;
  const couponId = typeof coupon === "string" ? coupon : coupon?.id;
  if (couponId) {
    const details = await stripeRequest(
      `/v1/coupons/${encodeURIComponent(couponId)}?expand%5B%5D=applies_to`,
      config
    );
    if (details.valid && details.percent_off === WELCOME_PERCENT && !details.applies_to?.products?.length) {
      return promotion.id;
    }
  }
  throw new Error("Enter a valid 15% newsletter welcome code.");
}

function christmasPricing(items, hasWelcomeCode) {
  const originalTotal = items.reduce((sum, item) => sum + item.unitAmount * item.quantity, 0);
  const eligibleTotal = items.reduce((sum, item) =>
    item.productId === CHAYAH_PRODUCT ? sum + item.unitAmount * item.quantity : sum, 0
  );
  if (!eligibleTotal) throw new Error("The Christmas code applies to Sailing to Chayah.");

  const welcomePercent = hasWelcomeCode ? WELCOME_PERCENT : 0;
  const expectedTotal = Math.round(
    (originalTotal * (100 - welcomePercent) - eligibleTotal * CHRISTMAS_PERCENT) / 100
  );
  // Stripe applies the welcome coupon to the prices sent to Checkout. Solve
  // for the subtotal that lets Stripe apply it and still reach the amount
  // calculated with both percentages based on the original prices.
  const stripeSubtotal = Math.round(expectedTotal * 100 / (100 - welcomePercent));
  const adjustment = originalTotal - stripeSubtotal;
  let eligibleSoFar = 0;
  let adjustmentSoFar = 0;
  const lineItems = items.flatMap((item) => {
    if (item.productId !== CHAYAH_PRODUCT) return [item];
    eligibleSoFar += item.unitAmount * item.quantity;
    const nextAdjustment = Math.round(adjustment * eligibleSoFar / eligibleTotal);
    const lineTotal = item.unitAmount * item.quantity - (nextAdjustment - adjustmentSoFar);
    adjustmentSoFar = nextAdjustment;
    // Stripe Checkout requires whole cents per unit. Distribute any extra
    // cents across copies so the rounded total and original quantity match.
    const unitAmount = Math.floor(lineTotal / item.quantity);
    const remainder = lineTotal % item.quantity;
    const lines = [{ ...item, quantity: item.quantity - remainder, unitAmount }];
    if (remainder) lines.push({ ...item, quantity: remainder, unitAmount: unitAmount + 1 });
    return lines;
  });
  return { lineItems, expectedTotal };
}

function buildStripeForm(items, config, pricing, promotionId) {
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("success_url", `${config.domain}/success.html?session_id={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${config.domain}/cancel.html`);
  // Required for Stripe's first-time-customer promotion-code restriction to work
  // with one-time Checkout payments.
  params.set("customer_creation", "always");
  if (promotionId) {
    params.set("discounts[0][promotion_code]", promotionId);
  } else if (!pricing && config.allowPromotionCodes !== false) {
    params.set("allow_promotion_codes", "true");
  }
  if (pricing) {
    params.set("metadata[christmas_code]", CHRISTMAS_CODE);
    params.set("custom_text[submit][message]", promotionId
      ? "Christmas and newsletter discounts are based on the original prices. Sailing to Chayah is 40% off before tax."
      : "The Christmas discount is included in the displayed prices for Sailing to Chayah.");
  }

  const fulfillment = buildFulfillmentSummary(items);
  params.set("metadata[ebook_delivery_quantity]", String(fulfillment.ebookDeliveryQuantity));
  params.set("metadata[ebook_delivery_source]", fulfillment.ebookDeliverySource);
  params.set("metadata[ebook_delivery_title]", "Sailing to Chayah: A Desperate Journey");
  params.set("metadata[ebook_delivery_format]", "EBook");
  params.set(
    "metadata[order_items]",
    items.map((item) => `${item.quantity} × ${item.name}`).join("; ")
  );

  if (config.enableStripeTax) {
    params.set("automatic_tax[enabled]", "true");
    params.set("billing_address_collection", "required");
  }

  const needsShipping = items.some((item) => item.requiresShipping);
  if (needsShipping) {
    config.shippingCountries.forEach((country, index) => {
      params.set(`shipping_address_collection[allowed_countries][${index}]`, country);
    });

    params.set("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
    params.set("shipping_options[0][shipping_rate_data][fixed_amount][amount]", "0");
    params.set("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "usd");
    params.set("shipping_options[0][shipping_rate_data][display_name]", "Free shipping");

    if (config.enableStripeTax) {
      params.set("shipping_options[0][shipping_rate_data][tax_behavior]", "exclusive");
      params.set("shipping_options[0][shipping_rate_data][tax_code]", "txcd_92010001");
    }
  }

  const lineItems = pricing?.lineItems || items;
  lineItems.forEach((item, index) => {
    params.set(`line_items[${index}][quantity]`, String(item.quantity));
    params.set(`line_items[${index}][price_data][currency]`, "usd");
    params.set(`line_items[${index}][price_data][unit_amount]`, String(item.unitAmount));
    if (config.enableStripeTax) {
      params.set(`line_items[${index}][price_data][tax_behavior]`, "exclusive");
      params.set(`line_items[${index}][price_data][product_data][tax_code]`, item.taxCode);
    }
    params.set(`line_items[${index}][price_data][product_data][name]`, item.name);
  });

  return params;
}

async function createCheckoutSession(items, config, codes = {}) {
  // Keep accepting the previous cart payload while older tabs are open.
  const legacyChristmasCode = String(codes.christmasCode || "").trim().toUpperCase();
  if (legacyChristmasCode && legacyChristmasCode !== CHRISTMAS_CODE) {
    throw new Error("Enter a valid promo code.");
  }
  const enteredCodes = String(codes.promoCodes ?? [legacyChristmasCode, codes.welcomeCode].join(" "))
    .split(/[\s,]+/).filter(Boolean);
  if (enteredCodes.some((code) => !/^[a-z0-9-]{1,50}$/i.test(code))) {
    throw new Error("Enter a valid promo code.");
  }
  const stripeCodes = enteredCodes.filter((code) => code.toUpperCase() !== CHRISTMAS_CODE);
  const hasChristmasCode = stripeCodes.length < enteredCodes.length;
  if (enteredCodes.length > 2 || stripeCodes.length > 1 ||
      enteredCodes.length - stripeCodes.length > 1) {
    throw new Error("This combination of promo codes can’t be applied.");
  }

  const [stripeCode] = stripeCodes;
  const pricing = hasChristmasCode ? christmasPricing(items, Boolean(stripeCode)) : null;
  const promotionId = stripeCode ? await getStripePromotion(stripeCode, config, hasChristmasCode) : null;
  const form = buildStripeForm(items, config, pricing, promotionId);
  const session = await stripeRequest("/v1/checkout/sessions", config, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (pricing && session.amount_subtotal - session.total_details?.amount_discount !== pricing.expectedTotal) {
    throw new Error("The discounts could not be applied to this cart. Please contact us for help.");
  }
  return session;
}

function verifyStripeSignature(rawBody, signatureHeader, webhookSecret) {
  if (!webhookSecret) {
    throw new Error("Missing STRIPE_WEBHOOK_SECRET on the server.");
  }

  if (!signatureHeader) {
    throw new Error("Missing Stripe-Signature header.");
  }

  const parts = Object.fromEntries(
    signatureHeader.split(",").map((segment) => {
      const [key, value] = segment.split("=");
      return [key, value];
    })
  );

  const timestamp = parts.t;
  const signature = parts.v1;

  if (!timestamp || !signature) {
    throw new Error("Invalid Stripe-Signature header.");
  }

  const payload = `${timestamp}.${rawBody}`;
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(payload, "utf8")
    .digest("hex");

  const expectedBuffer = Buffer.from(expected, "hex");
  const signatureBuffer = Buffer.from(signature, "hex");

  if (
    expectedBuffer.length !== signatureBuffer.length ||
    !crypto.timingSafeEqual(expectedBuffer, signatureBuffer)
  ) {
    throw new Error("Stripe webhook signature verification failed.");
  }
}

function recordCompletedOrder(session) {
  const metadata = session.metadata || {};
  return {
    receivedAt: new Date().toISOString(),
    sessionId: session.id,
    customerEmail: session.customer_details?.email || null,
    customerName: session.customer_details?.name || null,
    amountTotal: session.amount_total,
    currency: session.currency,
    shippingDetails: session.shipping_details || null,
    orderItems: metadata.order_items || "Not available.",
    ebookDeliveryQuantity: Math.max(0, Number(metadata.ebook_delivery_quantity || 0)),
    ebookDeliverySource: metadata.ebook_delivery_source || "none",
    metadata,
  };
}

async function stripeRequest(path, config, init = {}) {
  if (!config.stripeSecretKey) {
    throw new Error("Missing STRIPE_SECRET_KEY on the server.");
  }

  const stripeResponse = await fetch(`https://api.stripe.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.stripeSecretKey}`,
      ...(init.headers || {}),
    },
  });

  const data = await stripeResponse.json();
  if (!stripeResponse.ok) {
    throw new Error(data?.error?.message || `Stripe request failed for ${path}.`);
  }

  return data;
}

async function retrieveCheckoutSession(sessionId, config) {
  return stripeRequest(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, config);
}

async function sendAdminOrderEmail(order, config) {
  if (!config.resendApiKey || !config.orderFromEmail || !config.adminNotifyEmail) {
    console.log("Order email skipped: missing Resend configuration.");
    return;
  }

  const shipping = order.shippingDetails?.address
    ? [
        order.shippingDetails.name,
        order.shippingDetails.address.line1,
        order.shippingDetails.address.line2,
        `${order.shippingDetails.address.city || ""}, ${order.shippingDetails.address.state || ""} ${order.shippingDetails.address.postal_code || ""}`.trim(),
        order.shippingDetails.address.country,
      ]
        .filter(Boolean)
        .join("<br />")
    : "No shipping details provided.";

  const amount =
    typeof order.amountTotal === "number" ? (order.amountTotal / 100).toFixed(2) : "0.00";

  const resendResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: config.orderFromEmail,
      to: [config.adminNotifyEmail],
      subject: `New Love of Truth order: ${order.sessionId}`,
      html: `
        <h1>New Order Received</h1>
        <p><strong>Session ID:</strong> ${order.sessionId}</p>
        <p><strong>Customer:</strong> ${order.customerName || "Unknown"}</p>
        <p><strong>Email:</strong> ${order.customerEmail || "Unknown"}</p>
        <p><strong>Items:</strong> ${order.orderItems}</p>
        <p><strong>Total:</strong> $${amount} ${String(order.currency || "usd").toUpperCase()}</p>
        <p><strong>Shipping:</strong><br />${shipping}</p>
        <p><strong>Received:</strong> ${order.receivedAt}</p>
      `,
    }),
  });

  if (!resendResponse.ok) {
    throw new Error(`Resend email failed: ${await resendResponse.text()}`);
  }
}

async function sendCustomerOrderEmail(order, config) {
  if (!config.resendApiKey || !config.orderFromEmail || !order.customerEmail) {
    console.log("Customer email skipped: missing Resend configuration or customer email.");
    return;
  }

  const amount =
    typeof order.amountTotal === "number" ? (order.amountTotal / 100).toFixed(2) : "0.00";
  const shipping = order.shippingDetails?.address
    ? [
        order.shippingDetails.name,
        order.shippingDetails.address.line1,
        order.shippingDetails.address.line2,
        `${order.shippingDetails.address.city || ""}, ${order.shippingDetails.address.state || ""} ${order.shippingDetails.address.postal_code || ""}`.trim(),
        order.shippingDetails.address.country,
      ]
        .filter(Boolean)
        .join("<br />")
    : "";
  const ebookMessage =
    order.ebookDeliveryQuantity > 0 && config.bookfunnelEbookUrl
      ? `
        <p>Your order includes the ebook. You can access it here:</p>
        <p><a href="${config.bookfunnelEbookUrl}">Open your ebook on BookFunnel</a></p>
      `
      : "";
  const shippingMessage = shipping
    ? `<p><strong>Shipping address:</strong><br />${shipping}</p>`
    : "";

  const resendResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: `Love of Truth <${config.orderFromEmail}>`,
      to: [order.customerEmail],
      subject: "Order Confirmation",
      html: `
        <h1>Thank you for your order.</h1>
        <p>We received your order and payment successfully.</p>
        <p><strong>Order ID:</strong> ${order.sessionId}</p>
        <p><strong>Total:</strong> $${amount} ${String(order.currency || "usd").toUpperCase()}</p>
        ${shippingMessage}
        ${ebookMessage}
        <p>If you have any questions, just reply to this email.</p>
      `,
    }),
  });

  if (!resendResponse.ok) {
    throw new Error(`Resend customer email failed: ${await resendResponse.text()}`);
  }
}

async function sendContactEmail(submission, config) {
  if (!config.resendApiKey || !config.orderFromEmail || !config.contactToEmail) {
    throw new Error("Missing Resend configuration.");
  }

  const resendResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: `Love of Truth <${config.orderFromEmail}>`,
      to: [config.contactToEmail],
      subject: `Website Contact: ${submission.name}`,
      html: `
        <h1>New Contact Message</h1>
        <p><strong>Name:</strong> ${escapeHtml(submission.name)}</p>
        <p><strong>Email:</strong> ${escapeHtml(submission.email)}</p>
        <p><strong>Message:</strong><br />${escapeHtml(submission.message).replace(/\n/g, "<br />")}</p>
      `,
    }),
  });

  if (!resendResponse.ok) {
    throw new Error(`Resend contact email failed: ${await resendResponse.text()}`);
  }
}

module.exports = {
  getConfig,
  response,
  validateContactSubmission,
  validateItems,
  createCheckoutSession,
  retrieveCheckoutSession,
  verifyStripeSignature,
  recordCompletedOrder,
  sendAdminOrderEmail,
  sendCustomerOrderEmail,
  sendContactEmail,
};
