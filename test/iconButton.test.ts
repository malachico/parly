// The root tsconfig has no JSX and the root has no react, so react comes from web/ and is untyped here.
// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { describe, expect, it } from 'vitest';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { IconButton } from '../web/components/IconButton.js';

describe('IconButton', () => {
  it('uses the label as both aria-label and tooltip text', () => {
    const html: string = renderToStaticMarkup(createElement(IconButton, { icon: 'send', label: 'Send message' }));
    expect(html).toContain('aria-label="Send message"');
    expect(html).toContain('data-tip="Send message"');
    expect(html).toContain('type="button"');
  });
});
