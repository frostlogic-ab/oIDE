/**
 * The Design panel's sections when the selection can be edited (DesignPanel.tsx; screen-artifacts.md
 * › Design panel): Layout (W / H with Fixed, Hug or Fill, auto layout for flex containers), Spacing,
 * Text, Fill, Stroke, Radius, Effects and Opacity. A field hands its change to `onStyle` as CSS
 * declarations of one section (one step of pending edits, which the frame shows at once); dragging a
 * label previews without making an edit. The caller (Comments.tsx) keeps the edits and writes them.
 */
import { useId, useState, type ReactNode } from 'react';
import type { PreviewSelected } from '@oide/protocol';
import { cn } from '@oide/ui';
import { AlignGrid, ChoiceButtons, ColourField, cornersOf, NumberField, SelectField, SpacingBox, splitNumber, TextValueField, type Side } from './DesignEditFields';
import { gapOf, isTransparent, sizeLabel } from './designInspect';
import type { DesignEditSection } from './designEdits';
import { textStyleFor, textStyleLabel, variablesForColour, type DesignStyles } from './model';

export type StyleChange = [prop: string, value: string];

export interface DesignEditorProps {
  sel: PreviewSelected;
  /** Why the fields cannot change anything now (Code has unsaved edits, …); they show values only. */
  blocked?: string;
  /** Apply declarations of one section (`preview`: while dragging, not an edit yet). */
  onStyle: (section: DesignEditSection, changes: StyleChange[], opts?: { preview?: boolean }) => void;
  /** Font families to offer: the page's, then system stacks. */
  fonts: readonly string[];
  /** The page's colours, as swatches. */
  swatches: readonly string[];
  /** The design's scanned styles: colour fields name the variables holding their colour, Text its text style. */
  styles?: DesignStyles | null;
}

const round = (n: number) => Math.round(n * 100) / 100;

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="px-3 py-2.5 border-b border-line flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 id={id} className="m-0 flex-1 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Row({ children, cols = 2 }: { children: ReactNode; cols?: 1 | 2 | 3 }) {
  return <div className={cn('grid gap-2 items-center', cols === 1 ? 'grid-cols-1' : cols === 2 ? 'grid-cols-2' : 'grid-cols-3')}>{children}</div>;
}

function SmallButton({ children, onClick, disabled, pressed, label }: { children: ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean; label?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn('h-6 px-2 rounded-md border text-[11.5px] disabled:opacity-60', pressed ? 'border-accent bg-selected text-ink' : 'border-line-3 text-ink-2 hover:bg-raised')}
    >
      {children}
    </button>
  );
}

type SizeMode = 'fixed' | 'hug' | 'fill';
const SIZE_MODES: ReadonlyArray<{ value: SizeMode; label: string }> = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'hug', label: 'Hug' },
  { value: 'fill', label: 'Fill' },
];
const isFlex = (d: string | undefined) => !!d && /flex/.test(d);

/** Fixed, Hug (`fit-content`) or Fill (`100%`, or `flex: 1` along a flex parent's direction). */
export function sizeModeOf(sel: PreviewSelected, axis: 'width' | 'height'): SizeMode {
  const v = sel.inline?.[axis] ?? '';
  if (/^(fit-content|max-content|auto)$/.test(v)) return 'hug';
  if (v === '100%') return 'fill';
  const row = !(sel.parent?.flexDirection ?? 'row').startsWith('column');
  const along = axis === 'width' ? row : !row;
  if (isFlex(sel.parent?.display) && along && /^1(\s|$)/.test(sel.inline?.flex ?? '')) return 'fill';
  return 'fixed';
}

/** The declarations for a size mode. */
export function sizeChanges(sel: PreviewSelected, axis: 'width' | 'height', mode: SizeMode, px?: string): StyleChange[] {
  const row = !(sel.parent?.flexDirection ?? 'row').startsWith('column');
  const alongFlex = isFlex(sel.parent?.display) && (axis === 'width' ? row : !row);
  const clearFlex: StyleChange[] = alongFlex && /^1(\s|$)/.test(sel.inline?.flex ?? '') ? [['flex', '']] : [];
  if (mode === 'hug') return [[axis, 'fit-content'], ...clearFlex];
  if (mode === 'fill') return alongFlex ? [['flex', '1'], [axis, '']] : [[axis, '100%']];
  return [[axis, px ?? `${round(axis === 'width' ? sel.rect.w : sel.rect.h)}px`], ...clearFlex];
}

const WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900'].map((w) => ({ value: w, label: w }));
const BORDER_STYLES = ['none', 'solid', 'dashed', 'dotted', 'double'].map((v) => ({ value: v, label: v }));
const TEXT_ALIGN = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
  { value: 'justify', label: 'Justify' },
] as const;
const CORNERS = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'] as const;
const CORNER_LABELS = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

export function DesignEditor({ sel, blocked, onStyle, fonts, swatches, styles = null }: DesignEditorProps) {
  const s = sel.style;
  const off = !!blocked;
  const flex = isFlex(s.display);
  const gap = gapOf(sel);
  const fontsId = useId();
  const [linked, setLinked] = useState(true);
  const corners = cornersOf(s.borderRadius);
  const set = (section: DesignEditSection, prop: string, value: string) => onStyle(section, [[prop, value]]);
  const preview = (section: DesignEditSection, prop: string) => (value: string) => onStyle(section, [[prop, value]], { preview: true });
  const direction = s.flexDirection ?? 'row';
  const borderWidth = sel.box.border.top;
  const textStyle = sel.text ? textStyleFor(styles, s) : undefined;

  const spacing = (box: 'margin' | 'padding', side: Side | 'all', value: string) => set('spacing', side === 'all' ? box : `${box}-${side}`, value);

  return (
    <>
      <Section title="Layout">
        <Row>
          <NumberField label="W" name="Width" value={`${round(sel.rect.w)}px`} min={0} disabled={off} onCommit={(v) => onStyle('size', sizeChanges(sel, 'width', 'fixed', v))} onPreview={preview('size', 'width')} />
          <SelectField name="Width sizing" value={sizeModeOf(sel, 'width')} options={SIZE_MODES} disabled={off} onChange={(m) => onStyle('size', sizeChanges(sel, 'width', m as SizeMode))} />
          <NumberField label="H" name="Height" value={`${round(sel.rect.h)}px`} min={0} disabled={off} onCommit={(v) => onStyle('size', sizeChanges(sel, 'height', 'fixed', v))} onPreview={preview('size', 'height')} />
          <SelectField name="Height sizing" value={sizeModeOf(sel, 'height')} options={SIZE_MODES} disabled={off} onChange={(m) => onStyle('size', sizeChanges(sel, 'height', m as SizeMode))} />
        </Row>
        {flex ? (
          <div role="group" aria-label="Auto layout" className="flex flex-col gap-2 pt-1">
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-ink-3 flex-1">Auto layout</span>
              <ChoiceButtons
                name="Direction"
                value={direction.startsWith('column') ? 'column' : 'row'}
                disabled={off}
                options={[
                  { value: 'row', label: 'Horizontal' },
                  { value: 'column', label: 'Vertical' },
                ]}
                onChange={(d) => set('layout', 'flex-direction', d)}
              />
            </div>
            <div className="flex items-start gap-3">
              <AlignGrid direction={direction} justify={s.justifyContent} align={s.alignItems} disabled={off} onPick={(j, a) => onStyle('layout', [['justify-content', j], ['align-items', a]])} />
              <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                <NumberField label="Gap" name="Gap" value={gap ? (gap.row === '0' ? gap.column : gap.row) : '0px'} min={0} disabled={off} onCommit={(v) => set('layout', 'gap', v)} onPreview={preview('layout', 'gap')} />
                <label className="flex items-center gap-1.5 text-[11.5px] text-ink-2">
                  <input type="checkbox" checked={s.justifyContent === 'space-between'} disabled={off} onChange={(e) => set('layout', 'justify-content', e.target.checked ? 'space-between' : 'flex-start')} />
                  Space between
                </label>
                <label className="flex items-center gap-1.5 text-[11.5px] text-ink-2">
                  <input type="checkbox" checked={!!s.flexWrap && s.flexWrap !== 'nowrap'} disabled={off} onChange={(e) => set('layout', 'flex-wrap', e.target.checked ? 'wrap' : 'nowrap')} />
                  Wrap
                </label>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
            <span className="flex-1 truncate">Display {s.display ?? '—'}</span>
            {sel.nav.child && (
              <SmallButton
                disabled={off}
                onClick={() =>
                  onStyle('layout', [
                    ['display', 'flex'],
                    ['flex-direction', 'column'],
                  ])
                }
              >
                Add auto layout
              </SmallButton>
            )}
          </div>
        )}
      </Section>

      <Section title="Spacing">
        <SpacingBox margin={sel.box.margin} padding={sel.box.padding} content={sizeLabel(sel)} disabled={off} onCommit={spacing} />
      </Section>

      {sel.text && (
        <Section title="Text">
          {sel.textOnly && <p className="m-0 text-[11.5px] text-ink-3">Double-click the text in the preview to edit it.</p>}
          {textStyle && <span className="text-[11.5px] text-ink-3">Style <span className="font-mono text-ink">{textStyleLabel(textStyle)}</span></span>}
          <TextValueField name="Font family" value={s.fontFamily ?? ''} list={fontsId} disabled={off} onCommit={(v) => set('text', 'font-family', v)} />
          <datalist id={fontsId}>
            {fonts.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <Row>
            <NumberField label="Size" name="Font size" value={s.fontSize ?? '16px'} min={1} disabled={off} onCommit={(v) => set('text', 'font-size', v)} onPreview={preview('text', 'font-size')} />
            <SelectField name="Font weight" value={s.fontWeight ?? '400'} options={WEIGHTS} disabled={off} onChange={(v) => set('text', 'font-weight', v)} />
            <NumberField label="Line" name="Line height" value={s.lineHeight ?? 'normal'} unit="" min={0} disabled={off} onCommit={(v) => set('text', 'line-height', v)} onPreview={preview('text', 'line-height')} />
            <NumberField label="Letter" name="Letter spacing" value={s.letterSpacing === 'normal' || !s.letterSpacing ? '0px' : s.letterSpacing} step={0.1} disabled={off} onCommit={(v) => set('text', 'letter-spacing', v)} onPreview={preview('text', 'letter-spacing')} />
          </Row>
          <ChoiceButtons name="Text align" value={TEXT_ALIGN.find((a) => a.value === (s.textAlign === 'start' ? 'left' : s.textAlign === 'end' ? 'right' : s.textAlign))?.value} options={TEXT_ALIGN} disabled={off} onChange={(v) => set('text', 'text-align', v)} />
          <ColourField name="Text colour" value={s.color} vars={variablesForColour(styles, s.color)} swatches={swatches} disabled={off} onCommit={(v) => set('text', 'color', v)} onPreview={preview('text', 'color')} />
        </Section>
      )}

      <Section
        title="Fill"
        aside={
          !isTransparent(s.backgroundColor) && (
            <SmallButton disabled={off} onClick={() => set('fill', 'background-color', 'transparent')} label="Remove the fill">
              Remove
            </SmallButton>
          )
        }
      >
        {s.backgroundImage && <span className="text-[11.5px] text-ink-3 font-mono break-words">{s.backgroundImage}</span>}
        <ColourField name="Fill" value={isTransparent(s.backgroundColor) ? undefined : s.backgroundColor} vars={isTransparent(s.backgroundColor) ? [] : variablesForColour(styles, s.backgroundColor)} alpha swatches={swatches} disabled={off} onCommit={(v) => set('fill', 'background-color', v)} onPreview={preview('fill', 'background-color')} />
      </Section>

      <Section title="Stroke">
        <Row>
          <NumberField label="W" name="Stroke width" value={`${round(borderWidth)}px`} min={0} disabled={off} onCommit={(v) => onStyle('stroke', [['border-width', v], ...(!s.borderStyle || s.borderStyle === 'none' ? ([['border-style', 'solid']] as StyleChange[]) : [])])} onPreview={preview('stroke', 'border-width')} />
          <SelectField name="Stroke style" value={s.borderStyle ?? 'none'} options={BORDER_STYLES} disabled={off} onChange={(v) => set('stroke', 'border-style', v)} />
        </Row>
        <ColourField name="Stroke colour" value={s.borderColor} swatches={swatches} disabled={off} onCommit={(v) => set('stroke', 'border-color', v)} onPreview={preview('stroke', 'border-color')} />
      </Section>

      <Section
        title="Radius"
        aside={
          <SmallButton pressed={!linked} label={linked ? 'Set each corner' : 'Set all corners at once'} onClick={() => setLinked((l) => !l)}>
            {linked ? 'Corners' : 'Linked'}
          </SmallButton>
        }
      >
        {linked ? (
          <NumberField label="R" name="Radius" value={`${round(corners[0])}px`} min={0} disabled={off} onCommit={(v) => set('radius', 'border-radius', v)} onPreview={preview('radius', 'border-radius')} />
        ) : (
          <Row>
            {CORNERS.map((c, i) => (
              <NumberField key={c} label={CORNER_LABELS[i]!.split(' ').map((w) => w[0]).join('')} name={`Radius ${CORNER_LABELS[i]!.toLowerCase()}`} value={`${round(corners[i]!)}px`} min={0} disabled={off} onCommit={(v) => set('radius', c, v)} onPreview={preview('radius', c)} />
            ))}
          </Row>
        )}
      </Section>

      <Section title="Effects">
        <TextValueField name="Shadow" value={s.boxShadow && s.boxShadow !== 'none' ? s.boxShadow : ''} placeholder="0 4px 12px rgba(0, 0, 0, 0.25)" disabled={off} onCommit={(v) => set('effects', 'box-shadow', v || 'none')} />
      </Section>

      <Section title="Opacity">
        <NumberField
          label="%"
          name="Opacity"
          value={`${Math.round(Number(s.opacity ?? '1') * 100)}%`}
          unit="%"
          min={0}
          max={100}
          disabled={off}
          onCommit={(v) => {
            const n = splitNumber(v);
            if (n) set('opacity', 'opacity', String(round(Math.max(0, Math.min(100, n.n)) / 100)));
          }}
          onPreview={(v) => {
            const n = splitNumber(v);
            if (n) onStyle('opacity', [['opacity', String(round(n.n / 100))]], { preview: true });
          }}
        />
      </Section>
    </>
  );
}

/** System font stacks offered after the page's own fonts. */
export const SYSTEM_FONTS = ['Inter, system-ui, sans-serif', 'system-ui, sans-serif', "Georgia, 'Times New Roman', serif", "'JetBrains Mono', ui-monospace, monospace", 'ui-rounded, system-ui, sans-serif'];
