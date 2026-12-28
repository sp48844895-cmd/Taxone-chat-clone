"use client";

import { extractThreadButtons, humanizeMessageBody, isMachineButtonBody } from "@/lib/whatsapp/message-display";

/** Renders WhatsApp message text with light formatting and friendly button labels. */
export function MessageBody({
  text,
  buttonReply,
  onQuickReply,
}: {
  text: string;
  buttonReply?: boolean;
  onQuickReply?: (payload: string) => void;
}) {
  const buttons = extractThreadButtons(text);
  const display = humanizeMessageBody(text).replace(/\n\n\*Options \(button dabayein\):\*[\s\S]*?(?=\n\n_|$)/, "");
  const asButton = buttonReply ?? isMachineButtonBody(text);

  if (asButton) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
        <span aria-hidden className="text-[10px] opacity-80">
          ●
        </span>
        {display}
      </span>
    );
  }

  return (
    <div>
      <p className="whitespace-pre-wrap">{formatWhatsAppLines(display)}</p>
      {buttons.length > 0 && onQuickReply ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {buttons.map((button) => (
            <button
              key={button.id}
              type="button"
              className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary"
              onClick={() => onQuickReply(button.id)}
            >
              {button.title}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function formatWhatsAppLines(text: string): React.ReactNode {
  const lines = text.split("\n");
  return lines.map((line, index) => (
    <span key={index}>
      {index > 0 ? <br /> : null}
      {formatWhatsAppInline(line)}
    </span>
  ));
}

function formatWhatsAppInline(line: string): React.ReactNode {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("• ")) {
    return (
      <span className="block pl-1 text-[13px] leading-relaxed">
        <span className="text-primary">•</span>
        {formatWhatsAppInline(trimmed.slice(2))}
      </span>
    );
  }
  const parts = line.split(/(\*[^*\n]+\*|_[^_\n]+_)/g);
  return parts.map((part, index) => {
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <strong key={index}>{part.slice(1, -1)}</strong>;
    }
    if (part.startsWith("_") && part.endsWith("_") && part.length > 2) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    return <span key={index}>{part}</span>;
  });
}