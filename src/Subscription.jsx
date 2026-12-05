import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from './kit';
import { Icon } from './icons';
import Membership from './Membership';
import './subscription.css';

// Keep the supplied USD prices; annual prices are monthly equivalents.
const plans = [
  {
    name: '基础版', price: 50, yearlyPrice: 40,
    description: '安排好每一天',
    features: ['计划、课表与专注', '健康与生活费记录', '个人档案与时间线'],
  },
  {
    name: '进阶版', price: 99, yearlyPrice: 79, isPopular: true,
    description: '围绕目标持续成长',
    features: ['包含基础版功能', '人生主线与回顾分析', '个人知识库'],
  },
  {
    name: '互联版', price: 299, yearlyPrice: 239,
    description: '连接你的工具和设备',
    features: ['包含进阶版功能', '自定义模型、技能与工具', '飞书知识库与设备接入'],
  },
];
const dollars = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 });

function Price({ value }) {
  const [displayed, setDisplayed] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || from === value) {
      current.current = value;
      setDisplayed(value);
      return;
    }
    let frame, start;
    function tick(time) {
      start ??= time;
      const progress = Math.min(1, (time - start) / 420);
      current.current = from + (value - from) * (1 - (1 - progress) ** 3);
      setDisplayed(current.current);
      if (progress < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span className="pricing-amount">
    <span aria-hidden="true">{dollars.format(displayed)}</span>
    <span className="pricing-price-label">{dollars.format(value)}</span>
  </span>;
}

export default function Subscription({ s }) {
  const [annual, setAnnual] = useState(false);
  const [selected, setSelected] = useState(null);
  return <div className="page-body subscription-page">
    <section className="pricing-section" aria-label="零一订阅" lang="zh-CN">
      {s?.membership && <p className="pricing-membership"><Membership membership={s.membership}/></p>}
      <div className="pricing-toggle" role="group" aria-label="付费周期">
        <span className="pricing-toggle-pill" data-annual={annual} aria-hidden="true" />
        <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>月付</button>
        <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>年付</button>
      </div>
      <p className="pricing-billing" role="status">{annual ? '按年付费，以下为每月折算价' : '按月付费'}</p>
      <div className="pricing-grid">
        {plans.map((plan, index) => <article key={plan.name} aria-labelledby={`plan-${index}`}
          className={'pricing-card' + (plan.isPopular ? ' pricing-card-popular' : '')}>
          {plan.isPopular && <div className="pricing-popular">推荐</div>}
          <div className="pricing-summary">
            <h2 id={`plan-${index}`}>{plan.name}</h2>
            <p className="pricing-description">{plan.description}</p>
            <div className="pricing-price"><Price value={annual ? plan.yearlyPrice : plan.price} /><span>/ 月</span></div>
          </div>
          <ul className="pricing-features">
            {plan.features.map(feature => <li key={feature}><Icon name="check" size={20} /><span>{feature}</span></li>)}
          </ul>
          <Button kind={plan.isPopular ? 'primary wide' : 'wide'} className="pricing-action" onClick={() => setSelected(plan)}>选择{plan.name}</Button>
        </article>)}
      </div>
      <p className="pricing-preview-note">美元计价 · 方案预览，暂未开放购买</p>
    </section>
    {selected && <Modal title={selected.name} onClose={() => setSelected(null)} className="pricing-dialog">
      <p>{annual ? '年付折合' : '月付价格'} <strong>{dollars.format(annual ? selected.yearlyPrice : selected.price)} / 月</strong></p>
      {annual && <p>全年合计 {dollars.format(selected.yearlyPrice * 12)}。</p>}
      <p className="hint">美元计价，暂未开放购买。</p>
      <Button kind="primary wide" onClick={() => setSelected(null)}>返回方案</Button>
    </Modal>}
  </div>;
}
