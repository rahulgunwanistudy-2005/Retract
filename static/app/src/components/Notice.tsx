import { Text } from '@atlaskit/primitives';

export interface NoticeState {
  kind: 'success' | 'error';
  text: string;
}

/** Inline result of an action, announced to screen readers. */
export function Notice({ kind, text }: NoticeState) {
  return (
    <div role={kind === 'error' ? 'alert' : 'status'}>
      <Text color={kind === 'error' ? 'color.text.danger' : 'color.text.success'}>{text}</Text>
    </div>
  );
}
