import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The heading and first lines of a step. Opening a step moves the focus to its heading, so a screen reader says where the
 * person is and Tab goes on from there: every step starts with one.
 */
export function StepIntro({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="m-0 mb-1.5 text-[20px] font-semibold text-balance outline-none">
        {title}
      </h1>
      <p className="m-0 text-[13px] leading-normal text-ink-2">{children}</p>
    </>
  );
}
