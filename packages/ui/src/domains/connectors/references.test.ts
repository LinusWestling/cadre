import { expect, it } from 'vitest';
import { integrationLinks, removeIntegrationLink } from './references.ts';

it('labels exact supported resources without fetching them or exposing query strings in labels', () => {
  const gh = 'https://github.com/org/shop/issues/42';
  const se = 'https://team.sentry.io/issues/12/?query=test';
  const ph = 'https://us.posthog.com/project/42/insights/ABC';
  expect(integrationLinks([gh, gh, se, ph].join(' '))).toEqual([
    [gh, 'org/shop #42'],
    [se, 'Sentry #12'],
    [ph, 'PostHog · ABC'],
  ]);
  expect(
    integrationLinks('https://github.com.example.org/shop/store/pull/42 https://fakesentry.io/issues/9/'),
  ).toEqual([]);
});

it('removes exact URLs without damaging longer links or punctuation', () => {
  const url = 'https://github.com/acme/app/issues/1';
  expect(removeIntegrationLink(url + ', ' + url + '2 and (' + url + '). ' + url + '?x=3', url)).toBe(
    ', ' + url + '2 and (). ' + url + '?x=3',
  );
});
