/** A rating out of five. */
export const Stars = ({ value }: { value: number }) => (
  <p className="text-sm text-slate-800">
    <span aria-hidden="true" className="mr-1 text-amber-500">
      {'★'.repeat(value)}
      <span className="text-slate-300">{'★'.repeat(5 - value)}</span>
    </span>
    {value} out of 5
  </p>
);
