import { Text, View, useWindowDimensions, type TextStyle } from 'react-native';

import { lang } from '@/src/i18n';

/** Widest unbreakable word in ems. Thai, Japanese and Chinese break anywhere. */
export const wordEms = (text: string) =>
  /[\u0E00-\u0E7F\u3040-\u9FFF]/.test(text)
    ? 1
    : Math.max(...text.split(/[\s·–-]+|(?=\()/).map((word) => [...word].reduce((sum, c) => sum + (/[\uAC00-\uD7AF]/.test(c) ? 1 : 0.62), 0)));

type Props = { text: string; style: TextStyle & { fontSize: number }; center?: boolean; header?: boolean; maxScale?: number };

/** Text that keeps Korean words whole at a line end. Android has no prop for that, so each word is its own Text in a wrapping row. */
export function Words({ text, style, center, header, maxScale = 1.4 }: Props) {
  const { fontScale } = useWindowDimensions();
  const role = header ? 'header' : undefined;
  if (lang !== 'ko') {
    return <Text accessibilityRole={role} maxFontSizeMultiplier={maxScale} style={[style, center && { textAlign: 'center' }]}>{text}</Text>;
  }
  return (
    <View
      accessible
      accessibilityRole={role}
      accessibilityLabel={text}
      style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: center ? 'center' : 'flex-start', columnGap: style.fontSize * Math.min(fontScale, maxScale) * 0.26 }}
    >
      {text.split(' ').map((word, i) => (
        <Text key={i} maxFontSizeMultiplier={maxScale} style={[style, { flexShrink: 1 }]}>{word}</Text>
      ))}
    </View>
  );
}
