// Adapted from shadcn/ui (base-nova). The dashboard stylesheet supplies the
// series colors so the private viewer never needs to inject inline style tags.
import { cn } from "cn";
import { ResponsiveContainer, Tooltip } from "recharts";

export function ChartContainer({
  className,
  children,
}: {
  className?: string;
  children: React.ComponentProps<typeof ResponsiveContainer>["children"];
}) {
  return (
    <div
      data-slot="chart"
      className={cn(
        "flex min-w-0 justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground",
        className,
      )}
    >
      <ResponsiveContainer initialDimension={{ width: 320, height: 160 }}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}
export const ChartTooltip = Tooltip;
