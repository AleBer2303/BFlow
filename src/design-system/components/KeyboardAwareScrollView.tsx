/**
 * src/design-system/components/KeyboardAwareScrollView.tsx
 *
 * Universal keyboard-aware scroll container for BFlow.
 *
 * Guarantees that when any input in the app receives focus:
 * 1. Fields in the upper-middle part of the screen (already visible) are NOT moved or shifted.
 * 2. Only fields located in the lower-middle or bottom portion of the screen (obscured by keyboard)
 *    are smoothly adjusted by the exact delta needed to sit comfortably above the keyboard.
 * 3. Keeps a clean, compact clearance (~24pt) above the keyboard, preventing excessive empty space.
 * 4. Animates fluidly and imperceptibly, matching iOS native touch physics.
 * 5. Works universally for any existing or future field (via AppTextInput or native TextInput fallback).
 *
 * It also lets a child lock the page scroll while it owns a gesture (`useScrollLock`): the
 * Summary curve does it while a finger is on the chart, so a slightly diagonal drag walks
 * the month instead of scrolling the page (iOS gives the gesture to UIScrollView otherwise).
 *
 * And it lets a child take the page back to its top (`usePageScroll`): a card that opens at the
 * top of a tab while the user is far below (the checklist's delete question and edit form)
 * glides the page up to the start instead of opening off screen.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Dimensions,
  Keyboard,
  Platform,
  ScrollView,
  TextInput,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from 'react-native';
import Reanimated, {
  type SharedValue,
  type useAnimatedScrollHandler,
} from 'react-native-reanimated';

export interface KeyboardAwareContextValue {
  /**
   * Registers a focused input element to check whether it needs to be scrolled into view.
   * @param node The TextInput host instance or ref
   * @param customOffset Clearance in points above the keyboard
   */
  registerInputFocus: (node: any, customOffset?: number) => void;
  isKeyboardVisible: boolean;
  keyboardHeight: number;
}

const KeyboardAwareContext = createContext<KeyboardAwareContextValue>({
  registerInputFocus: () => {},
  isKeyboardVisible: false,
  keyboardHeight: 0,
});

/**
 * Hook allowing any child input (such as AppTextInput) to request automatic
 * scroll adjustment when focused.
 */
export function useKeyboardAware(): KeyboardAwareContextValue {
  return useContext(KeyboardAwareContext);
}

export interface ScrollLockContextValue {
  /**
   * Stops the page from scrolling until the returned release function is called. Locks
   * stack: the page scrolls again once every holder has released. Releasing twice is safe.
   */
  lockScroll: () => () => void;
}

const NO_SCROLL_LOCK: ScrollLockContextValue = { lockScroll: () => () => undefined };
const ScrollLockContext = createContext<ScrollLockContextValue>(NO_SCROLL_LOCK);

/** Outside a KeyboardAwareScrollView it does nothing, so components work anywhere. */
export function useScrollLock(): ScrollLockContextValue {
  return useContext(ScrollLockContext);
}

export interface PageScrollOptions {
  /** False with Reduce Motion: the page jumps instead of gliding. Default true. */
  animated?: boolean;
}

export interface PageScrollContextValue {
  /** Scrolls the page back to its very top (smoothly unless `animated` is false). */
  scrollToTop: (options?: PageScrollOptions) => void;
}

const NO_PAGE_SCROLL: PageScrollContextValue = { scrollToTop: () => undefined };
const PageScrollContext = createContext<PageScrollContextValue>(NO_PAGE_SCROLL);

/** Outside a KeyboardAwareScrollView it does nothing, so components work anywhere. */
export function usePageScroll(): PageScrollContextValue {
  return useContext(PageScrollContext);
}

/** For tests and previews that render a screen without the workspace scroll view. */
export const PageScrollProvider = PageScrollContext.Provider;

export type KeyboardAwareScrollViewElement = React.ElementRef<typeof ScrollView>;

export interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  /**
   * Clearance above the keyboard when scrolling to the focused input.
   * Defaults to 24 points for a clean, natural iOS margin without empty voids.
   */
  extraScrollHeight?: number;
  /** Optional UI-thread scroll handler from Reanimated `useAnimatedScrollHandler`. */
  animatedScrollHandler?: ReturnType<typeof useAnimatedScrollHandler>;
  /** Shared scroll Y offset kept in sync by `animatedScrollHandler` on the UI thread. */
  scrollYShared?: SharedValue<number>;
}

export const KeyboardAwareScrollView = React.forwardRef<
  KeyboardAwareScrollViewElement,
  KeyboardAwareScrollViewProps
>(function KeyboardAwareScrollView(
  {
    children,
    extraScrollHeight = 24,
    animatedScrollHandler,
    scrollYShared,
    keyboardShouldPersistTaps = 'handled',
    keyboardDismissMode = Platform.OS === 'ios' ? 'interactive' : 'on-drag',
    automaticallyAdjustKeyboardInsets = Platform.OS === 'ios',
    contentInsetAdjustmentBehavior = 'automatic',
    contentContainerStyle,
    onScroll,
    scrollEventThrottle = 16,
    scrollEnabled = true,
    ...rest
  },
  forwardedRef
) {
  const innerScrollRef = useRef<KeyboardAwareScrollViewElement | null>(null);
  const keyboardHeightRef = useRef<number>(0);
  const scrollYRef = useRef<number>(0);
  const focusedNodeRef = useRef<any>(null);

  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const scrollLockCountRef = useRef(0);
  const [isScrollLocked, setIsScrollLocked] = useState(false);

  const scrollLockValue = useMemo<ScrollLockContextValue>(() => {
    const apply = (locked: boolean) => {
      // Native first: the scroll view must stop before it recognizes the drag, which can
      // happen before React commits the new prop. The state keeps the prop in sync.
      const node = innerScrollRef.current as unknown as {
        setNativeProps?: (props: { scrollEnabled: boolean }) => void;
      } | null;
      node?.setNativeProps?.({ scrollEnabled: !locked && scrollEnabled });
      setIsScrollLocked(locked);
    };

    return {
      lockScroll: () => {
        scrollLockCountRef.current += 1;
        if (scrollLockCountRef.current === 1) {
          apply(true);
        }
        let isReleased = false;
        return () => {
          if (isReleased) {
            return;
          }
          isReleased = true;
          scrollLockCountRef.current -= 1;
          if (scrollLockCountRef.current === 0) {
            apply(false);
          }
        };
      },
    };
  }, [scrollEnabled]);

  useImperativeHandle(forwardedRef, () => innerScrollRef.current as KeyboardAwareScrollViewElement);

  const scrollToTop = useCallback((options: PageScrollOptions = {}) => {
    innerScrollRef.current?.scrollTo({ y: 0, animated: options.animated ?? true });
    scrollYRef.current = 0;
  }, []);

  const pageScrollValue = useMemo<PageScrollContextValue>(() => ({ scrollToTop }), [scrollToTop]);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (e?.nativeEvent?.contentOffset?.y !== undefined) {
        scrollYRef.current = e.nativeEvent.contentOffset.y;
      }
      onScroll?.(e);
    },
    [onScroll]
  );

  const checkAndScrollInput = useCallback(
    (inputNode: any, clearance = extraScrollHeight) => {
      if (!inputNode || !innerScrollRef.current) return;

      // Web platform fallback
      if (Platform.OS === 'web') {
        if (typeof inputNode.scrollIntoView === 'function') {
          inputNode.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return;
      }

      const windowHeight = Dimensions.get('window').height;
      const currentKbHeight = keyboardHeightRef.current;

      // If keyboard is closed (height <= 0), no adjustment needed
      if (currentKbHeight <= 0) return;

      const keyboardTopY = windowHeight - currentKbHeight;
      const topSafeMargin = 64; // Safe clearance below status bar and dynamic island
      const bottomClearance = clearance; // Compact clearance (24pt)

      const handleScreenY = (screenY: number, height: number) => {
        if (typeof screenY !== 'number' || isNaN(screenY)) return;

        const inputTop = screenY;
        const inputHeight = height > 0 ? height : 44;
        const inputBottom = screenY + inputHeight;

        // RULE 1: If input is already in the upper-middle area of the screen
        // and its bottom has sufficient clearance above the keyboard, DO NOT SCROLL.
        if (
          inputTop >= topSafeMargin &&
          inputBottom <= keyboardTopY - bottomClearance
        ) {
          return;
        }

        // RULE 2: If input is in lower-middle or obscured by keyboard,
        // scroll ONLY the exact delta needed to sit smoothly above the keyboard.
        let delta = 0;
        if (inputBottom > keyboardTopY - bottomClearance) {
          delta = inputBottom - (keyboardTopY - bottomClearance);
        } else if (inputTop < topSafeMargin) {
          delta = inputTop - topSafeMargin;
        }

        if (Math.abs(delta) > 3) {
          const currentScrollY = scrollYShared ? scrollYShared.value : scrollYRef.current;
          const targetScrollY = Math.max(0, currentScrollY + delta);
          innerScrollRef.current?.scrollTo({ y: targetScrollY, animated: true });
          scrollYRef.current = targetScrollY;
        }
      };

      // 1. Try measureInWindow (returns direct window coordinates)
      if (typeof (inputNode as any).measureInWindow === 'function') {
        try {
          (inputNode as any).measureInWindow((_x: number, y: number, _w: number, h: number) => {
            handleScreenY(y, h);
          });
          return;
        } catch {
          // Fall through
        }
      }

      // 2. Try measure (returns pageX/pageY coordinates)
      if (typeof (inputNode as any).measure === 'function') {
        try {
          (inputNode as any).measure(
            (_x: number, _y: number, _w: number, h: number, _px: number, pageY: number) => {
              handleScreenY(pageY, h);
            }
          );
          return;
        } catch {
          // Fall through
        }
      }

      // 3. Try measureLayout relative to ScrollView inner content
      if (typeof (inputNode as any).measureLayout === 'function') {
        try {
          (inputNode as any).measureLayout(
            innerScrollRef.current,
            (_x: number, contentY: number, _w: number, h: number) => {
              const currentScrollY = scrollYShared ? scrollYShared.value : scrollYRef.current;
              const screenY = contentY - currentScrollY;
              handleScreenY(screenY, h);
            },
            () => {}
          );
          return;
        } catch {
          // Fall through
        }
      }
    },
    [extraScrollHeight, scrollYShared]
  );

  const registerInputFocus = useCallback(
    (node: any, customOffset = extraScrollHeight) => {
      focusedNodeRef.current = node;

      // If keyboard is already visible (user shifting between fields):
      if (keyboardHeightRef.current > 0) {
        setTimeout(() => {
          checkAndScrollInput(node, customOffset);
        }, 50);
      }
    },
    [extraScrollHeight, checkAndScrollInput]
  );

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      const height = e?.endCoordinates ? e.endCoordinates.height : 0;
      keyboardHeightRef.current = height;
      setKeyboardHeight(height);
      setIsKeyboardVisible(true);

      const targetNode =
        focusedNodeRef.current ??
        (TextInput.State as any)?.currentlyFocusedInput?.();

      if (targetNode) {
        // Run check as keyboard begins sliding up
        setTimeout(() => {
          checkAndScrollInput(targetNode, extraScrollHeight);
        }, 70);
      }
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      keyboardHeightRef.current = 0;
      setKeyboardHeight(0);
      setIsKeyboardVisible(false);
      focusedNodeRef.current = null;
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [extraScrollHeight, checkAndScrollInput]);

  // Memoized so a re-render of the scroll view does not re-render every input (R-21).
  const contextValue = useMemo<KeyboardAwareContextValue>(
    () => ({ registerInputFocus, isKeyboardVisible, keyboardHeight }),
    [registerInputFocus, isKeyboardVisible, keyboardHeight]
  );

  const resolvedContentContainerStyle = [
    contentContainerStyle,
    Platform.OS !== 'ios' && isKeyboardVisible && keyboardHeight > 0
      ? {
          paddingBottom:
            (typeof contentContainerStyle === 'object' &&
            contentContainerStyle !== null &&
            'paddingBottom' in contentContainerStyle
              ? Number((contentContainerStyle as any).paddingBottom || 0)
              : 0) +
            keyboardHeight +
            24,
        }
      : null,
  ];

  return (
    <KeyboardAwareContext.Provider value={contextValue}>
      <PageScrollContext.Provider value={pageScrollValue}>
      <ScrollLockContext.Provider value={scrollLockValue}>
        {animatedScrollHandler ? (
          <Reanimated.ScrollView
            ref={innerScrollRef as any}
            scrollEnabled={scrollEnabled && !isScrollLocked}
            onScroll={animatedScrollHandler}
            scrollEventThrottle={8}
            keyboardShouldPersistTaps={keyboardShouldPersistTaps}
            keyboardDismissMode={keyboardDismissMode}
            automaticallyAdjustKeyboardInsets={automaticallyAdjustKeyboardInsets}
            contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
            contentContainerStyle={resolvedContentContainerStyle}
            {...(rest as any)}
          >
            {children}
          </Reanimated.ScrollView>
        ) : (
          <ScrollView
            ref={innerScrollRef}
            scrollEnabled={scrollEnabled && !isScrollLocked}
            onScroll={handleScroll}
            scrollEventThrottle={scrollEventThrottle}
            keyboardShouldPersistTaps={keyboardShouldPersistTaps}
            keyboardDismissMode={keyboardDismissMode}
            automaticallyAdjustKeyboardInsets={automaticallyAdjustKeyboardInsets}
            contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
            contentContainerStyle={resolvedContentContainerStyle}
            {...rest}
          >
            {children}
          </ScrollView>
        )}
      </ScrollLockContext.Provider>
      </PageScrollContext.Provider>
    </KeyboardAwareContext.Provider>
  );
});
