# AI Shopping Agent (in-browser)

Live: https://ramesh-lama.github.io/shopping-agent/

A shopping assistant that runs entirely in the browser: `openai/gpt-oss-120b` on GroqCloud
with four tools (search products, product details, list categories, place order) over a CSV catalog.

- **API key:** each visitor enters their own Groq key ([get one free](https://console.groq.com/keys)).
  It is kept in the browser (session only, unless "Remember on this device" is ticked) and sent only to Groq.
- **Orders:** saved in the visitor's browser (`localStorage`); download them as `orders.csv` from the sidebar.

| File | Purpose |
|---|---|
| `index.html` | Chat UI, key dialog, orders sidebar |
| `agent.js` | Agent loop, tool definitions, CSV catalog search, order logic (no DOM; testable in Node) |
| `products.csv` | Product catalog — edit it and push to update the store |

Run locally: `python3 -m http.server` in this folder, then open http://localhost:8000.
