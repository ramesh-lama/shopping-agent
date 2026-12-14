// In-browser shopping agent: GPT-OSS-120B on GroqCloud with four tools over a CSV catalog.
// No DOM code here, so it can be tested from Node as well.

export const MODEL = "openai/gpt-oss-120b";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MAX_STEPS = 8;

export const SYSTEM_PROMPT = `You are a helpful shopping assistant for an online store.

- Use search_products to find items. Translate the request into filters:
  "under $20" -> max_price=20, "4.5+ rating" -> min_rating=4.5, "organic" -> organic_only=true,
  and keep \`query\` to the core product keyword (e.g. "honey").
- Only recommend products that the tools returned. Never invent products, prices or ratings.
- Present results as a short markdown table with id, name, price and rating.
- If nothing matches, say so and suggest relaxing a filter.
- To order: make sure you know the product id, quantity, customer's full name and shipping address.
  Ask for whatever is missing. Then summarise the order (item, quantity, total) and ask the user to
  confirm. Call place_order only after the user says yes. Report the order number afterwards.`;

// ---------- CSV ----------

export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((v) => v.trim() !== ""));
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

export function toCSV(rows, fields) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [fields.join(","), ...rows.map((r) => fields.map((f) => esc(r[f])).join(","))].join("\r\n") + "\r\n";
}

const truthy = (v) => ["1", "true", "yes", "y"].includes(String(v).toLowerCase());

export function loadCatalog(csvText) {
  return parseCSV(csvText).map((p) => ({
    id: Number(p.id),
    name: p.name,
    brand: p.brand,
    category: p.category,
    description: p.description,
    price: Number(p.price),
    rating: Number(p.rating),
    reviews: Number(p.reviews),
    organic: truthy(p.organic),
    in_stock: truthy(p.in_stock),
  }));
}

// ---------- Store ----------

export const ORDER_FIELDS = [
  "id", "product_id", "product_name", "quantity", "unit_price", "total_price",
  "customer_name", "address", "status", "created_at",
];

/** orderStore: { list(): order[], save(orders): void } */
export function createStore(products, orderStore) {
  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

  function search({ query = "", category = null, max_price = null, min_price = null,
                    min_rating = null, organic_only = false, in_stock_only = true, limit = 10 } = {}) {
    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const maxP = num(max_price), minP = num(min_price), minR = num(min_rating);
    return products
      .filter((p) => {
        const hay = `${p.name} ${p.brand} ${p.description}`.toLowerCase();
        if (words.some((w) => !hay.includes(w))) return false;
        if (category && p.category.toLowerCase() !== String(category).toLowerCase()) return false;
        if (maxP !== null && p.price > maxP) return false;
        if (minP !== null && p.price < minP) return false;
        if (minR !== null && p.rating < minR) return false;
        if (organic_only && !p.organic) return false;
        if (in_stock_only && !p.in_stock) return false;
        return true;
      })
      .sort((a, b) => b.rating - a.rating || b.reviews - a.reviews)
      .slice(0, Math.max(1, Math.min(Number(limit) || 10, 50)));
  }

  const get = (id) => products.find((p) => p.id === Number(id)) ?? null;
  const categories = () => [...new Set(products.map((p) => p.category))].sort();

  function insertOrder(product_id, quantity, customer_name, address) {
    const product = get(product_id);
    quantity = Number(quantity);
    if (!product) throw new Error(`No product with id ${product_id}.`);
    if (!product.in_stock) throw new Error(`'${product.name}' is out of stock.`);
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error("Quantity must be a whole number of at least 1.");
    if (!String(customer_name || "").trim() || !String(address || "").trim())
      throw new Error("Customer name and address are required.");
    const orders = orderStore.list();
    const order = {
      id: orders.reduce((m, o) => Math.max(m, Number(o.id)), 0) + 1,
      product_id: product.id,
      product_name: product.name,
      quantity,
      unit_price: product.price,
      total_price: Math.round(product.price * quantity * 100) / 100,
      customer_name: String(customer_name).trim(),
      address: String(address).trim(),
      status: "placed",
      created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
    };
    orderStore.save([...orders, order]);
    return order;
  }

  return { search, get, categories, insertOrder, listOrders: () => [...orderStore.list()].reverse() };
}

// ---------- Tools ----------

const fmt = (p) =>
  `[id=${p.id}] ${p.name} by ${p.brand} — $${p.price.toFixed(2)}, ${p.rating}★ (${p.reviews} reviews)` +
  `${p.organic ? ", organic" : ""}, ${p.in_stock ? "in stock" : "OUT OF STOCK"}`;

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "search_products",
      description: "Search the store catalog. Keep `query` short; use the other filters for price, rating and organic.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: 'Keywords matched against product name, brand and description, e.g. "honey".' },
          category: { type: "string", description: "Optional exact category (call list_categories to see them)." },
          max_price: { type: "number", description: "Maximum price in USD (inclusive)." },
          min_price: { type: "number", description: "Minimum price in USD (inclusive)." },
          min_rating: { type: "number", description: "Minimum star rating, 0-5 (inclusive)." },
          organic_only: { type: "boolean", description: "Only return certified-organic products." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_product_details",
      description: "Get full details of one product by its id.",
      parameters: { type: "object", properties: { product_id: { type: "integer" } }, required: ["product_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "list_categories",
      description: "List the product categories available in the store.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "place_order",
      description:
        "Place an order for a product. Only call this after the user has explicitly confirmed the exact product, quantity, their name and shipping address.",
      parameters: {
        type: "object",
        properties: {
          product_id: { type: "integer", description: "The id of the product to order." },
          quantity: { type: "integer", description: "Number of units (at least 1)." },
          customer_name: { type: "string", description: "Full name of the customer." },
          address: { type: "string", description: "Shipping address." },
        },
        required: ["product_id", "quantity", "customer_name", "address"],
      },
    },
  },
];

export function runTool(store, name, args) {
  switch (name) {
    case "search_products": {
      const r = store.search(args);
      return r.length ? r.map(fmt).join("\n") : "No products matched those filters.";
    }
    case "get_product_details": {
      const p = store.get(args.product_id);
      return p ? `${fmt(p)}\nCategory: ${p.category}\nDescription: ${p.description}` : `No product with id ${args.product_id}.`;
    }
    case "list_categories":
      return store.categories().join(", ");
    case "place_order":
      try {
        const o = store.insertOrder(args.product_id, args.quantity, args.customer_name, args.address);
        return `Order #${o.id} placed: ${o.quantity} x ${o.product_name} at $${o.unit_price.toFixed(2)} = ` +
          `$${o.total_price.toFixed(2)}, shipping to ${o.customer_name}, ${o.address}.`;
      } catch (e) {
        return `Order failed: ${e.message}`;
      }
    default:
      return `Unknown tool: ${name}`;
  }
}

// ---------- Agent loop ----------

export class GroqError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function callGroq(apiKey, messages, fetchImpl, signal) {
  const res = await fetchImpl(GROQ_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, tool_choice: "auto", temperature: 0 }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Groq API error (HTTP ${res.status})`;
    throw new GroqError(res.status, res.status === 401 ? "That Groq API key was rejected. Check it and try again." : msg);
  }
  return data.choices[0].message;
}

/**
 * Run one user turn. `history` is the conversation so far (without the system prompt) and is
 * extended in place with the assistant/tool messages. Returns { reply, toolCalls }.
 */
export async function runTurn({ apiKey, store, history, userText, fetchImpl = fetch, signal }) {
  history.push({ role: "user", content: userText });
  const toolCalls = [];
  for (let step = 0; step < MAX_STEPS; step++) {
    const msg = await callGroq(apiKey, [{ role: "system", content: SYSTEM_PROMPT }, ...history], fetchImpl, signal);
    const calls = msg.tool_calls || [];
    history.push({ role: "assistant", content: msg.content ?? "", ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) return { reply: msg.content || "(no reply)", toolCalls };
    for (const tc of calls) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || "{}"); } catch { /* leave empty */ }
      const result = runTool(store, tc.function.name, args);
      toolCalls.push({ name: tc.function.name, args, result });
      history.push({ role: "tool", tool_call_id: tc.id, content: result });
    }
  }
  return { reply: "Sorry, I couldn't finish that request. Please try rephrasing it.", toolCalls };
}
