/** The corrected fact: the old value struck through, the new value beside it. */
export function Fact({ oldValue, newValue }: { oldValue: string | null; newValue: string | null }) {
  return (
    <p className="rt-fact">
      {oldValue ? (
        <span className="rt-struck">
          <span className="rt-sr">Was: </span>
          {oldValue}
        </span>
      ) : null}
      {newValue ? (
        <span className="rt-new">
          <span className="rt-sr">Now: </span>
          {newValue}
        </span>
      ) : null}
    </p>
  );
}
