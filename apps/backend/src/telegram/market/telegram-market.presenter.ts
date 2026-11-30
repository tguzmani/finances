import { Injectable } from '@nestjs/common';
import { createCanvas } from '@napi-rs/canvas';
import { MarketDraft } from './telegram-market.service';

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'America/Caracas',
});

const money = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

@Injectable()
export class TelegramMarketPresenter {
  image(draft: MarketDraft): Buffer {
    const sections = this.sections(draft);
    const width = 960;
    const height = 264 + draft.lines.length * 62 + sections.length * 44;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const ink = '#edf4fa';
    const muted = '#a8bacd';

    const text = (
      value: string, x: number, y: number, size: number, color: string,
      align: 'left' | 'right' = 'left', bold = false,
    ) => {
      ctx.font = `${bold ? 'bold ' : ''}${size}px "DejaVu Sans"`;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };

    ctx.fillStyle = '#101923';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#182532';
    ctx.beginPath();
    ctx.roundRect(22, 22, width - 44, height - 44, 24);
    ctx.fill();

    text('Shared groceries with Esther', 52, 76, 33, ink, 'left', true);
    text(`${dateFormatter.format(draft.date)}  ·  Parallel rate ${money.format(draft.rate)} VES/USD`, 52, 114, 22, muted);
    text('ACCOUNT', 52, 162, 18, muted, 'left', true);
    text('VES', 695, 162, 18, muted, 'right', true);
    text('USD', 908, 162, 18, muted, 'right', true);

    let y = 182;
    for (const { side, lines, vesCents, usdCents } of sections) {
      const accent = side === 'Debit' ? '#77e3bf' : '#f7c781';
      ctx.fillStyle = '#223344';
      ctx.fillRect(44, y, 872, 38);
      text(side.toUpperCase(), 52, y + 26, 18, accent, 'left', true);
      y += 44;

      for (const line of lines) {
        text(line.account, 52, y + (line.detail ? 25 : 36), 24, ink, 'left', true);
        if (line.detail) text(line.detail, 52, y + 48, 18, muted);
        text(money.format(line.vesCents / 100), 695, y + 36, 24, ink, 'right');
        text(money.format(line.usdCents / 100), 908, y + 36, 24, ink, 'right');
        y += 62;
      }

      // Both sides have the same total, displayed once below the credit section.
      if (side === 'Credit') {
        ctx.fillStyle = '#3a5064';
        ctx.fillRect(52, y, 856, 1);
        text('BALANCED TOTAL PER SIDE', 52, y + 38, 18, muted, 'left', true);
        text(money.format(vesCents / 100), 695, y + 38, 24, ink, 'right', true);
        text(money.format(usdCents / 100), 908, y + 38, 24, ink, 'right', true);
      }
    }

    return canvas.toBuffer('image/png');
  }

  fallback(draft: MarketDraft): string {
    const sections = this.sections(draft);
    const total = sections[0];
    const amount = (ves: number, usd: number) =>
      `${money.format(ves / 100)} VES · $${money.format(usd / 100)}`;

    return [
      '🧾 <b>Shared groceries with Esther</b>',
      `📅 ${dateFormatter.format(draft.date)}`,
      `💱 Parallel rate · ${money.format(draft.rate)} VES/USD`,
      '',
      ...sections.flatMap(({ side, lines }) => [
        `${side === 'Debit' ? '🟢' : '🟠'} <b>${side}</b>`,
        ...lines.map((line) => `• ${line.account}${line.detail ? ` · ${line.detail}` : ''}\n  ${amount(line.vesCents, line.usdCents)}`),
        '',
      ]),
      `⚖️ <b>Total per side</b> · ${amount(total.vesCents, total.usdCents)}`,
    ].join('\n');
  }

  private sections({ lines }: MarketDraft) {
    return (['Debit', 'Credit'] as const).map((side) => {
      const entries = lines.filter((line) => line.side === side);
      return {
        side,
        lines: entries,
        vesCents: entries.reduce((sum, line) => sum + line.vesCents, 0),
        usdCents: entries.reduce((sum, line) => sum + line.usdCents, 0),
      };
    });
  }
}
