import { apiUrl } from "./apiBase.js";
import { FunctionCallDefinition } from "./geminilive.js";

/**
 * Show Alert Box Tool
 * Displays a browser alert dialog with a custom message
 */
export class ShowAlertTool extends FunctionCallDefinition {
  constructor() {
    super(
      "show_alert",
      "Displays an alert dialog box with a message to the user",
      {
        type: "object",
        properties: {
          message: {
            type: "string",
            description: "The message to display in the alert box"
          },
          title: {
            type: "string",
            description: "Optional title prefix for the alert message"
          }
        }
      },
      ["message"]
    );
  }

  functionToCall(parameters) {
    const message = parameters.message || "Alert!";
    const title = parameters.title;

    // Construct the full alert message
    const fullMessage = title ? `${title}: ${message}` : message;

    // Show the alert
    alert(fullMessage);

    console.log(`Alert shown: ${fullMessage}`);
  }
}

/**
 * Add CSS Style Tool
 * Injects CSS styles into the current page with !important flag
 */
export class AddCSSStyleTool extends FunctionCallDefinition {
  constructor() {
    super(
      "add_css_style",
      "Injects CSS styles into the current page with !important flag",
      {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector to target elements (e.g., 'body', '.class', '#id')"
          },
          property: {
            type: "string",
            description: "CSS property to set (e.g., 'background-color', 'font-size', 'display')"
          },
          value: {
            type: "string",
            description: "Value for the CSS property (e.g., 'red', '20px', 'none')"
          },
          styleId: {
            type: "string",
            description: "Optional ID for the style element (for updating existing styles)"
          }
        }
      },
      ["selector", "property", "value"]
    );
  }

  functionToCall(parameters) {
    const { selector, property, value, styleId } = parameters;

    // Create or find the style element
    let styleElement;
    if (styleId) {
      styleElement = document.getElementById(styleId);
      if (!styleElement) {
        styleElement = document.createElement('style');
        styleElement.id = styleId;
        document.head.appendChild(styleElement);
      }
    } else {
      styleElement = document.createElement('style');
      document.head.appendChild(styleElement);
    }

    // Create the CSS rule with !important
    const cssRule = `${selector} { ${property}: ${value} !important; }`;

    // Add the CSS rule to the style element
    if (styleId) {
      // If using an ID, replace the content
      styleElement.textContent = cssRule;
    } else {
      // Otherwise append to any existing content
      styleElement.textContent += cssRule;
    }

    console.log(`🎨 CSS style injected: ${cssRule}`);
    console.log(`   Applied to ${document.querySelectorAll(selector).length} element(s)`);
  }
}

/**
 * Mem0 hosted API: search via backend (POST /api/memory/search), same filters as
 * MemoryClient.search(query, filters={user_id}).
 */
export class QueryMemoryTool extends FunctionCallDefinition {
  constructor() {
    super(
      "query_memory",
      "Search Mem0 stored memories for this user to reuse past context.",
      {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Natural language search over stored memories.",
          },
        },
      },
      ["query"]
    );
  }

  functionToCall(parameters) {
    const query = parameters.query || "";
    const uid =
      localStorage.getItem("gemini_mem0_user_id") || "anonymous";
    const headers = { "Content-Type": "application/json" };
    const secret = import.meta.env.VITE_MEM0_API_SECRET;
    if (secret) {
      headers["X-Mem0-Api-Secret"] = secret;
    }
    return fetch(apiUrl("/api/memory/search"), {
      method: "POST",
      headers,
      body: JSON.stringify({ query, user_id: uid }),
    }).then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(data.error || r.statusText || "memory search failed");
      }
      const raw = Array.isArray(data.results) ? data.results : [];
      const sorted = [...raw].sort(
        (a, b) => (Number(b.score) || 0) - (Number(a.score) || 0)
      );
      const top = sorted.slice(0, 10);
      const points = top
        .map((m) =>
          typeof m === "string"
            ? m
            : m.memory || m.text || m.content || ""
        )
        .filter(Boolean);
      if (!points.length) {
        return "No relevant memories found.";
      }
      return `Memory summary: ${points.join("; ")}`;
    });
  }
}
