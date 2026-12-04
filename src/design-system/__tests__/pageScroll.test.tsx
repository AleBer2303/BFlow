/**
 * `usePageScroll` (KeyboardAwareScrollView): a card that opens at the top of a tab takes the page
 * back to its very start, smoothly unless asked to jump.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';
import {
  KeyboardAwareScrollView,
  usePageScroll,
  type KeyboardAwareScrollViewElement,
  type PageScrollContextValue,
} from '../components/KeyboardAwareScrollView';

function setup() {
  let api: PageScrollContextValue | null = null;
  function Probe() {
    api = usePageScroll();
    return <Text>contenido</Text>;
  }
  const ref = React.createRef<KeyboardAwareScrollViewElement>();
  render(
    <KeyboardAwareScrollView ref={ref} testID="page">
      <Probe />
    </KeyboardAwareScrollView>
  );
  const scrollView = ref.current as unknown as { scrollTo: jest.Mock };
  scrollView.scrollTo = jest.fn();
  return { api: api as unknown as PageScrollContextValue, scrollView };
}

describe('usePageScroll', () => {
  it('glides the page back to its very top', () => {
    const { api, scrollView } = setup();
    fireEvent.scroll(screen.getByTestId('page'), { nativeEvent: { contentOffset: { y: 1500 } } });
    api.scrollToTop();
    expect(scrollView.scrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
  });

  it('jumps without animation when asked (Reduce Motion)', () => {
    const { api, scrollView } = setup();
    api.scrollToTop({ animated: false });
    expect(scrollView.scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
  });

  it('does nothing outside a scroll view', () => {
    let outside: PageScrollContextValue | null = null;
    function Probe() {
      outside = usePageScroll();
      return null;
    }
    render(<Probe />);
    expect(() => (outside as unknown as PageScrollContextValue).scrollToTop()).not.toThrow();
  });
});
