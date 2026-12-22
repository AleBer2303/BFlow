/**
 * src/platform/datePicker/NativeDatePicker.types.ts
 *
 * Shared contract for the platform-native day/month/year date picker (ADR 0047).
 */

export interface NativeDatePickerProps {
  visible: boolean;
  /** Currently selected ISO date (`YYYY-MM-DD`) or null when empty. */
  value: string | null;
  /** Active month (`YYYY-MM`) used as opening hint when `value` is null. */
  initialMonthKey?: string;
  /** Sheet title on iOS. */
  title: string;
  onConfirm: (isoDate: string) => void;
  onCancel: () => void;
  testID: string;
}
