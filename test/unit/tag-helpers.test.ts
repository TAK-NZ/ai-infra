import { generateStandardTags } from '../../lib/utils/tag-helpers';
import { mockDemoConfig, mockProdConfig } from '../__fixtures__/mock-configs';

describe('generateStandardTags', () => {
  it('tags Demo as Dev-Test with the AiInfra component', () => {
    expect(generateStandardTags(mockDemoConfig, 'dev-test')).toEqual({
      Project: 'TAK.NZ',
      Environment: 'Demo',
      Component: 'AiInfra',
      ManagedBy: 'CDK',
      'Environment Type': 'Dev-Test',
    });
  });

  it('tags Prod and honours defaults from context', () => {
    const tags = generateStandardTags(mockProdConfig, 'prod', { project: 'Other', component: 'X' });
    expect(tags.Environment).toBe('Prod');
    expect(tags['Environment Type']).toBe('Prod');
    expect(tags.Project).toBe('Other');
    expect(tags.Component).toBe('X');
  });
});
