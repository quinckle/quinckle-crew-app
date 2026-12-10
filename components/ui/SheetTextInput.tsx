/**
 * A TextInput whose `autoFocus` waits for the bottom sheet it is in to arrive,
 * so the sheet's slide and the keyboard's don't run into each other. Outside a
 * sheet it focuses straight away, like any input.
 */
import { createContext, useContext, useEffect, useImperativeHandle, useRef } from 'react';
import { TextInput, type TextInputProps } from 'react-native';

/** False while a bottom sheet is still sliding in. */
export const SheetLandedContext = createContext(true);

export function SheetTextInput({ autoFocus, ref, ...props }: TextInputProps & { ref?: React.Ref<TextInput> }) {
  const landed = useContext(SheetLandedContext);
  const inner = useRef<TextInput>(null);
  useImperativeHandle(ref, () => inner.current as TextInput, []);
  useEffect(() => {
    if (autoFocus && landed) inner.current?.focus();
  }, [autoFocus, landed]);
  return <TextInput ref={inner} {...props} />;
}
