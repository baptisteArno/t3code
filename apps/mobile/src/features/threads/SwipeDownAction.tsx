import * as Haptics from "expo-haptics";
import { useEffectEvent, useState, type ReactNode } from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

const SWIPE_DOWN_THRESHOLD = 28;
const SWIPE_DOWN_MAX_TRAVEL = 40;

function selectionHaptic() {
  void Haptics.selectionAsync();
}

/** Dragging the child down and letting go past a short travel runs `onSwipe`; a shorter drag does nothing. */
export function SwipeDownAction(props: {
  readonly onSwipe: () => void;
  readonly children: ReactNode;
}) {
  const offsetY = useSharedValue(0);
  const pastThreshold = useSharedValue(false);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: offsetY.get() }] }));
  const swipe = useEffectEvent(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    props.onSwipe();
  });
  // Activating the pan cancels the child's touch, so a swipe never also presses it.
  const [gesture] = useState(() =>
    Gesture.Pan()
      .activeOffsetY(8)
      .failOffsetY(-8)
      .failOffsetX([-24, 24])
      .onUpdate((event) => {
        const travel = Math.max(0, event.translationY);
        offsetY.set(Math.min(SWIPE_DOWN_MAX_TRAVEL, travel * 0.6));
        const past = travel >= SWIPE_DOWN_THRESHOLD;
        if (past !== pastThreshold.get()) {
          pastThreshold.set(past);
          if (past) runOnJS(selectionHaptic)();
        }
      })
      .onEnd((event) => {
        if (event.translationY >= SWIPE_DOWN_THRESHOLD) runOnJS(swipe)();
      })
      .onFinalize(() => {
        pastThreshold.set(false);
        offsetY.set(withSpring(0, { duration: 220, dampingRatio: 0.8 }));
      }),
  );
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={style}>{props.children}</Animated.View>
    </GestureDetector>
  );
}
