import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { MemrExamComponent } from './memr-exam.component';
import { DevicesService } from '../../../../../services/devices/devices.service';
import { ExamService } from '../../../../../controllers/exam.service';
import { StateModel } from '../../../../../models/state/state.service';

describe('MemrExamComponent back button', () => {
  let component: MemrExamComponent;
  let fixture: ComponentFixture<MemrExamComponent>;
  let devicesService: jasmine.SpyObj<DevicesService>;
  let examService: jasmine.SpyObj<ExamService>;

  const canGoBack = () => TestBed.inject(StateModel).getState().canGoBack();

  beforeEach(async () => {
    devicesService = jasmine.createSpyObj<DevicesService>('DevicesService', [
      'confirmSingleDeviceId',
      'deviceNotFound',
      'abortExams',
      'isDeviceMessagePending',
      'getDeviceById$',
    ]);
    devicesService.confirmSingleDeviceId.and.resolveTo(undefined);
    devicesService.deviceNotFound.and.resolveTo(undefined);
    devicesService.abortExams.and.resolveTo(undefined);
    devicesService.isDeviceMessagePending.and.resolveTo(false);

    examService = jasmine.createSpyObj<ExamService>('ExamService', [
      'submitDefault',
      'resetDefault',
      'submitPartialDefault',
      'navigateToTargetDefault',
      'backDefault',
      'canGoBackDefault',
    ]);
    examService.backDefault.and.resolveTo(undefined);
    examService.canGoBackDefault.and.returnValue(true);

    await TestBed.configureTestingModule({
      declarations: [MemrExamComponent],
      imports: [
        TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' }, preloadLangs: true }),
      ],
      providers: [
        { provide: DevicesService, useValue: devicesService },
        { provide: ExamService, useValue: examService },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(MemrExamComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('allows Back in the Ready step, returning to the previous page', async () => {
    expect(component.currentStep).toBe('Ready');
    expect(canGoBack()).toBeTrue();

    await examService.back();
    expect(examService.backDefault).toHaveBeenCalled();
  });

  it('disables Back when there is no earlier page', async () => {
    examService.canGoBackDefault.and.returnValue(false);
    expect(canGoBack()).toBeFalse();

    await examService.back();
    expect(examService.backDefault).not.toHaveBeenCalled();
  });

  it('disables Back as soon as the exam is started', async () => {
    component.nextStep();
    expect(canGoBack()).toBeFalse();

    await fixture.whenStable();
    await examService.back();
    expect(examService.backDefault).not.toHaveBeenCalled();
  });

  it('does not go back while the device is busy', async () => {
    devicesService.isDeviceMessagePending.and.resolveTo(true);

    await examService.back();
    expect(examService.backDefault).not.toHaveBeenCalled();
  });

  it('does not send an abort to the device when leaving before the exam started', async () => {
    devicesService.confirmSingleDeviceId.and.resolveTo('tympan-1');
    component.deviceId = 'tympan-1';
    fixture.destroy();
    await fixture.whenStable();

    expect(devicesService.abortExams).not.toHaveBeenCalled();
  });
});
