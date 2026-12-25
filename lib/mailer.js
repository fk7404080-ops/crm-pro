import net from "node:net";
import tls from "node:tls";

const HEADER_UNSAFE = /[\r\n]+/g;

function cleanHeader(value) {
  return String(value || "").replace(HEADER_UNSAFE, " ").trim();
}

function readSmtpResponse(socket) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      for (let i = lines.length - 2; i >= 0; i -= 1) {
        const line = lines[i];
        if (/^\d{3} /.test(line)) {
          cleanup();
          const code = Number.parseInt(line.slice(0, 3), 10);
          return resolve({ code, text: buffer });
        }
      }
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      cleanup();
      reject(new Error("SMTP connection timed out."));
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("timeout", onTimeout);
  });
}

async function smtpCommand(socket, command, expectedCodes) {
  if (command !== null) {
    socket.write(`${command}\r\n`);
  }
  const resp = await readSmtpResponse(socket);
  if (!expectedCodes.includes(resp.code)) {
    throw new Error(`SMTP error (${resp.code}): ${resp.text.trim()}`);
  }
  return resp;
}

function dotStuff(body) {
  return String(body || "")
    .replace(/\r?\n/g, "\r\n")
    .replace(/(^|\r\n)\./g, "$1..");
}

export async function sendMail(settings, { to, subject, text }) {
  if (!settings?.smtpEnabled) {
    return { sent: false, reason: "smtp_not_configured" };
  }

  const recipient = cleanHeader(to);
  const sender = cleanHeader(settings.smtpFrom);
  const cleanSubject = cleanHeader(subject);
  if (!recipient || !sender) {
    return { sent: false, reason: "invalid_address" };
  }

  const useImplicitTls = settings.smtpPort === 465;
  let socket = useImplicitTls
    ? tls.connect({ host: settings.smtpHost, port: settings.smtpPort, servername: settings.smtpHost })
    : net.connect({ host: settings.smtpHost, port: settings.smtpPort });

  socket.setTimeout(10_000);

  await new Promise((resolve, reject) => {
    const onConnect = () => {
      socket.off("error", reject);
      resolve();
    };
    socket.once(useImplicitTls ? "secureConnect" : "connect", onConnect);
    socket.once("error", reject);
  });

  try {
    await smtpCommand(socket, null, [220]);
    const ehlo = await smtpCommand(socket, "EHLO crm-pro.local", [250]);

    if (!useImplicitTls && /STARTTLS/i.test(ehlo.text)) {
      await smtpCommand(socket, "STARTTLS", [220]);
      socket = await new Promise((resolve, reject) => {
        const upgraded = tls.connect(
          { socket, servername: settings.smtpHost },
          () => resolve(upgraded),
        );
        upgraded.setTimeout(10_000);
        upgraded.once("error", reject);
      });
      await smtpCommand(socket, "EHLO crm-pro.local", [250]);
    }

    if (settings.smtpUser && settings.smtpPassword) {
      await smtpCommand(socket, "AUTH LOGIN", [334]);
      await smtpCommand(socket, Buffer.from(settings.smtpUser, "utf8").toString("base64"), [334]);
      await smtpCommand(socket, Buffer.from(settings.smtpPassword, "utf8").toString("base64"), [235]);
    }

    await smtpCommand(socket, `MAIL FROM:<${sender}>`, [250]);
    await smtpCommand(socket, `RCPT TO:<${recipient}>`, [250, 251]);
    await smtpCommand(socket, "DATA", [354]);

    const message = [
      `From: ${sender}`,
      `To: ${recipient}`,
      `Subject: ${cleanSubject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      dotStuff(text),
      ".",
    ].join("\r\n");

    await smtpCommand(socket, message, [250]);
    await smtpCommand(socket, "QUIT", [221]).catch(() => {});
    return { sent: true };
  } finally {
    socket.end();
  }
}

export function passwordResetMessage(to, resetUrl) {
  return {
    to,
    subject: "CRM Pro — Password reset verification",
    text: [
      "A password reset was requested for your CRM Pro account.",
      "",
      `Use this link within 30 minutes to set a new password:`,
      resetUrl,
      "",
      "If you did not request this, you can safely ignore this email.",
    ].join("\n"),
  };
}
