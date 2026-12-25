// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { areaCropSetting, setAreaCrop } from './areaCrop';

beforeEach(() => localStorage.clear());

it('copies unless the switch was turned on', () => {
  expect(areaCropSetting()).toBe('copy');
  localStorage.setItem('gawk:area-crop', 'anything');
  expect(areaCropSetting()).toBe('copy');
  setAreaCrop('direct');
  expect(areaCropSetting()).toBe('direct');
  setAreaCrop('copy');
  expect(localStorage.length).toBe(0);
});
