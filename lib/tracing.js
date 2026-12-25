import { SpanStatusCode, trace } from "@opentelemetry/api";

const tracer = () => trace.getTracer("crm-pro");

/** Exports spans only when an OTLP endpoint is configured; otherwise the API calls are no-ops. */
export async function startTracing() {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT && !process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return null;
  const { NodeSDK } = await import("@opentelemetry/sdk-node");
  const { OTLPTraceExporter } = await import("@opentelemetry/exporter-trace-otlp-http");
  const sdk = new NodeSDK({ serviceName: process.env.OTEL_SERVICE_NAME || "crm-pro", traceExporter: new OTLPTraceExporter() });
  sdk.start();
  return sdk;
}

export function traced(name, fn, attributes = {}) {
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}

export function traceRequests(req, res, next) {
  tracer().startActiveSpan(`${req.method}`, (span) => {
    res.on("close", () => {
      // The route pattern keeps reset and invite tokens out of span names.
      const route = req.route?.path || "unmatched";
      span.updateName(`${req.method} ${route}`);
      span.setAttributes({ "http.request.method": req.method, "http.route": String(route), "http.response.status_code": res.statusCode });
      if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    });
    next();
  });
}
