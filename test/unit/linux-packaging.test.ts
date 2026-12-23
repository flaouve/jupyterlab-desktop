import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const repoRoot = path.resolve(__dirname, '../..');

const read = (relative: string) =>
  fs.readFileSync(path.join(repoRoot, relative), 'utf8');

// The deb and rpm postinst runs as root and installs an AppArmor profile, so it
// has to stay in step with the electron-builder release we ship against.
describe('the Linux after-install script', () => {
  it('carries the app-builder-lib template it is derived from, unedited', () => {
    const upstream = read(
      'node_modules/app-builder-lib/templates/linux/after-install.tpl'
    );

    const ours = read('electron-builder-scripts/linux_after_install.sh');

    // compare the slice rather than assert startsWith, so the electron-builder
    // bump that breaks this gets shown what drifted
    expect(ours.slice(0, upstream.length)).toBe(upstream);
  });

  it('links jlab into the PATH on top of what the template does', () => {
    const ours = read('electron-builder-scripts/linux_after_install.sh');

    expect(ours).toContain(
      "ln -sf '/opt/${sanitizedProductName}/resources/app/jlab' /usr/bin/jlab"
    );
  });

  it('is wired into both package targets through electron-builder', () => {
    const build = JSON.parse(read('package.json')).build;

    for (const target of [build.deb, build.rpm]) {
      expect(target.afterInstall).toBe('build/linux_after_install.sh');
      expect(target.fpm ?? []).not.toContain(
        '--after-install=build/linux_after_install.sh'
      );
    }
  });
});

// Naming even one dependency replaces electron-builder's whole default list
// instead of adding to it, and those defaults (getDefaultDepends in
// app-builder-lib's FpmTarget) are what Electron needs in order to load at all.
// An rpm that named only libXScrnSaver could not find libnspr4.
describe('the Linux runtime dependencies', () => {
  it.each(['deb', 'rpm'])('are left to electron-builder for the %s', target => {
    const build = JSON.parse(read('package.json')).build;

    expect(build[target].depends).toBeUndefined();
  });
});

describe('AppImage packaging and Gear Lever / AppImageUpdate support', () => {
  const updateInfo =
    'gh-releases-zsync|jupyterlab|jupyterlab-desktop|latest|JupyterLab-x64.AppImage.zsync';
  const loadWorkflow = () =>
    yaml.load(read('.github/workflows/publish.yml')) as any;

  it('includes AppImage in the Linux build targets', () => {
    const build = JSON.parse(read('package.json')).build;

    expect(build.linux.target).toContain('AppImage');
  });

  it('embeds update info and generates zsync before uploading and verifying', () => {
    const steps = loadWorkflow().jobs.publish.steps;
    const embedIndex = steps.findIndex(
      (step: any) =>
        step.name === 'Embed AppImage update info and generate zsync'
    );
    const uploadIndex = steps.findIndex(
      (step: any) => step.name === 'Upload AppImage x64 Installer'
    );
    const verifyIndex = steps.findIndex(
      (step: any) =>
        step.name ===
        'Verify the AppImage can actually launch and has update info'
    );

    expect(embedIndex).toBeGreaterThan(-1);
    expect(uploadIndex).toBeGreaterThan(-1);
    expect(verifyIndex).toBeGreaterThan(-1);
    expect(embedIndex).toBeLessThan(uploadIndex);
    expect(embedIndex).toBeLessThan(verifyIndex);

    const embedStep = steps[embedIndex];
    expect(embedStep.if).toBe("matrix.cfg.platform == 'linux-64'");
    expect(embedStep.run).toContain('readelf');
    expect(embedStep.run).toContain('binutils');
    expect(embedStep.run).toContain('zsyncmake');
    expect(embedStep.run).toContain('zsync');
    expect(embedStep.run).toContain('node scripts/embedAppImageUpdateInfo.js');
    expect(embedStep.run).toContain('dist/JupyterLab.AppImage');
    expect(embedStep.run).toContain(updateInfo);
    expect(embedStep.run).toContain('--zsync dist/JupyterLab-x64.AppImage.zsync');
    expect(embedStep.run).toContain('--asset-name JupyterLab-x64.AppImage');
  });

  it('uploads the AppImage and zsync file as linux-64 artifacts', () => {
    const steps = loadWorkflow().jobs.publish.steps;
    const uploadStep = steps.find(
      (step: any) => step.name === 'Upload AppImage x64 Installer'
    );

    expect(uploadStep).toBeDefined();
    expect(uploadStep.if).toBe("matrix.cfg.platform == 'linux-64'");
    expect(uploadStep.with.path).toContain('dist/JupyterLab.AppImage');
    expect(uploadStep.with.path).toContain('dist/JupyterLab-x64.AppImage.zsync');
  });

  it('verifies the embedded update info, zsync URL, and AppImage launch', () => {
    const steps = loadWorkflow().jobs.publish.steps;
    const verifyStep = steps.find(
      (step: any) =>
        step.name ===
        'Verify the AppImage can actually launch and has update info'
    );

    expect(verifyStep).toBeDefined();
    expect(verifyStep.if).toBe("matrix.cfg.platform == 'linux-64'");
    expect(verifyStep.run).toContain(
      `node scripts/embedAppImageUpdateInfo.js --verify dist/JupyterLab.AppImage "${updateInfo}"`
    );
    expect(verifyStep.run).toContain('URL: JupyterLab-x64.AppImage');
    expect(verifyStep.run).toContain('dist/JupyterLab-x64.AppImage.zsync');
    expect(verifyStep.run).toContain('xvfb-run');
    expect(verifyStep.run).toContain(
      './dist/JupyterLab.AppImage --appimage-extract-and-run --version'
    );
  });

  it('uploads the AppImage and zsync files as release assets with overwrite', () => {
    const steps = loadWorkflow().jobs['upload-release-assets'].steps;
    const appImageStep = steps.find(
      (step: any) =>
        step.with?.file === 'dist/JupyterLab.AppImage' &&
        step.with?.asset_name === 'JupyterLab-x64.AppImage'
    );
    const zsyncStep = steps.find(
      (step: any) =>
        step.with?.file === 'dist/JupyterLab-x64.AppImage.zsync' &&
        step.with?.asset_name === 'JupyterLab-x64.AppImage.zsync'
    );

    expect(appImageStep).toBeDefined();
    expect(appImageStep.with.overwrite).toBe(true);
    expect(zsyncStep).toBeDefined();
    expect(zsyncStep.with.overwrite).toBe(true);
  });
});
