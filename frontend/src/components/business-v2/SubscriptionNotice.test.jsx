import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import SubscriptionNotice from './SubscriptionNotice';
jest.mock('./UI', () => ({primaryClass: ''}));

test('operational tabs reuse subscription data and billing, focus and timer still refresh it', async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  const root = createRoot(document.createElement('div'));
  const access = {status: 'ACTIVE', active: true};
  const context = {business: {id: 'test'}, permissions: {}, subscriptionAccess: access};
  const api = jest.fn().mockResolvedValue({subscriptionAccess: access});
  const render = section => act(async () => root.render(<SubscriptionNotice {...{context, api, section}} lang="en"/>));
  try {
    await render('catalogue');
    await render('sales');
    await render('inventory');
    expect(api).not.toHaveBeenCalled();
    await render('billing');
    await render('returns');
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => window.dispatchEvent(new Event('focus')));
    await act(async () => jest.advanceTimersByTime(60000));
    expect(api).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    jest.useRealTimers();
  }
});
