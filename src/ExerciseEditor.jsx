import { Icon } from './icons';
import { Button } from './OfficialUi';
const changeAt = (xs, i, obj) =>
  xs.map((item, k) => (k === i ? { ...item, ...obj } : item));
export default function ExerciseEditor({ value, onChange }) {
  const exercises = Array.isArray(value) ? value : [];
  function update(i, obj) {
    onChange(changeAt(exercises, i, obj));
  }
  return (
    <fieldset className="exercise-list">
      <legend>训练动作与组次</legend>
      {exercises.map((ex, i) => (
        <div className="exercise" key={i}>
          <label className="community-field field">
            <span>动作名称</span>
            <input
              required
              value={ex.title || ''}
              onChange={(e) => update(i, { title: e.target.value })}
            />
          </label>
          {ex.sets.map((set, j) => (
            <div className="set-line" key={j}>
              <strong>第 {j + 1} 组</strong>
              <label className="community-field field">
                <span>次数</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  value={set.reps ?? ''}
                  onChange={(e) =>
                    update(i, {
                      sets: changeAt(ex.sets, j, {
                        reps:
                          e.target.value === '' ? null : Number(e.target.value),
                      }),
                    })
                  }
                />
              </label>
              <label className="community-field field">
                <span>重量 kg</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={set.weightKg ?? ''}
                  onChange={(e) =>
                    update(i, {
                      sets: changeAt(ex.sets, j, {
                        weightKg:
                          e.target.value === '' ? null : Number(e.target.value),
                      }),
                    })
                  }
                />
              </label>
              <button
                type="button"
                aria-label={'移除第 ' + (j + 1) + ' 组'}
                onClick={() =>
                  update(i, { sets: ex.sets.filter((_, k) => k !== j) })
                }
              >
                <Icon name="close" size={18}/>
              </button>
            </div>
          ))}
          <div className="actions">
            <Button
              kind="small"
              onClick={() =>
                update(i, {
                  sets: [
                    ...ex.sets,
                    {
                      index:
                        Math.max(-1, ...ex.sets.map((s) => s.index ?? -1)) + 1,
                      type: 'normal',
                    },
                  ],
                })
              }
            >
              添加一组
            </Button>
            <Button
              kind="small"
              onClick={() => onChange(exercises.filter((_, k) => k !== i))}
            >
              移除动作
            </Button>
          </div>
        </div>
      ))}
      <Button
        kind="small"
        onClick={() =>
          onChange([
            ...exercises,
            { title: '', sets: [{ index: 0, type: 'normal' }] },
          ])
        }
      >
        添加训练动作
      </Button>
    </fieldset>
  );
}
