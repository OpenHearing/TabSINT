import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs/internal/Subscription';
import { PageModel } from '../../../../../models/page/page.service';
import { DevicesService } from '../../../../../services/devices/devices.service';
import { DeviceStatus, DeviceType, DialogType } from '../../../../../utilities/constants';
import { Paths } from '../../../../../services/paths.service';
import { Logger } from '../../../../../services/logger.service';
import { Notifications } from '../../../../../services/notifications.service';
import { ResultsModel } from '../../../../../models/results/results-model.service';
import { ExamService } from '../../../../../controllers/exam.service';
import { ResultsInterface } from '../../../../../models/results/results.interface';
import { PageInterface } from '../../../../../models/page/page.interface';
import { IDevice } from '../../../../../interfaces/devices/device.interface';
import { DialogDataInterface } from '../../../../../interfaces/dialog-data.interface';
import {
  MemrExamInterface,
  MemrQueueExamInterface,
  MemrExamSubmissionInterface,
  MemrResponseInterface,
  MemrResultsInterface,
} from './memr-exam.interface';
import { StateInterface } from '../../../../../models/state/state.interface';
import { StateModel } from '../../../../../models/state/state.service';
import { memrSchema } from '../../../../../../schema/response-areas/memr.schema';
import { getCurrentDatetime } from '../../../../../utilities/exam-helper-functions';

@Component({
  selector: 'app-memr-exam',
  templateUrl: './memr-exam.component.html',
  styleUrl: './memr-exam.component.css',
})
export class MemrExamComponent implements OnInit, OnDestroy {
  private readonly logger = inject(Logger);
  private readonly devicesService = inject(DevicesService);
  private readonly examService = inject(ExamService);
  private readonly notifications = inject(Notifications);
  private readonly pageModel = inject(PageModel);
  private readonly resultsModel = inject(ResultsModel);
  private readonly stateModel = inject(StateModel);
  private readonly paths = inject(Paths);

  // Core Data
  DeviceStatus = DeviceStatus;
  results: ResultsInterface;
  state: StateInterface;
  memrResults?: MemrResultsInterface;
  memrExamProperties: MemrExamInterface = {
    type: memrSchema.properties.type.default,
    enableSkip: memrSchema.properties.enableSkip.default,
    responseRequired: memrSchema.properties.responseRequired.default,
    tabsintId: memrSchema.properties.tabsintId.default,
    soundFileName: memrSchema.properties.soundFileName.default,
    recordFileFolder: memrSchema.properties.recordFileFolder.default,
    nRepeats: memrSchema.properties.nRepeats.default,
    useMetaRMS: memrSchema.properties.useMetaRMS.default,
    elicitorLevelChange: memrSchema.properties.elicitorLevelChange.default,
    elicitorLevelArray: memrSchema.properties.elicitorLevelArray.default,
    probeStimulusLevel: memrSchema.properties.probeStimulusLevel.default,
    submissionIntervalMs: memrSchema.properties.submissionIntervalMs.default,
    probeOutputChannel: memrSchema.properties.probeOutputChannel.default,
    elicitorOutputChannel: memrSchema.properties.elicitorOutputChannel.default,
    bleDelayPerTrial: memrSchema.properties.bleDelayPerTrial.default,
    autoSubmit: memrSchema.properties.autoSubmit.default,
  };
  inputParameterMap = new Map<string, string>(); // Parameter map to display to the user in ready state
  trialsPerBlock: number = 0;
  blockCount: number = 0;
  currentBlockIndex: number = -1;
  deviceId: string | undefined;
  device: IDevice | undefined;

  // Configuration Variables
  allowableDevices = [DeviceType.Tympan];
  currentStep: string = 'Ready';
  chinchillaType = 'Chinchilla';
  humanType = 'Human';
  knownStates = ['OFF', 'PLAYING', 'POSTTRIAL', 'READY', 'POSTBLOCK'];

  // Controller variables
  instructions: string = 'Press submit to start the exam.';
  pctComplete: number = 0;
  blocksComplete: number = 0;
  shouldAbort: boolean = false;
  isRequestingResults: boolean = false;
  /** Set as soon as Submit starts the exam, before the device has been told to begin. */
  private hasStarted = false;
  private abortPromise: Promise<void> | undefined;
  datestring: string | undefined;

  // Subscriptions
  pageSubscription: Subscription | undefined;
  stateSubscription: Subscription | undefined;
  resultsSubscription: Subscription | undefined;
  deviceSubscription: Subscription | undefined;

  /** The current page's response, as written by this response area (results of each completed exam). */
  get response(): MemrResponseInterface {
    return this.results.currentPage.response as MemrResponseInterface;
  }

  constructor() {
    this.state = this.stateModel.getState();
    this.results = this.resultsModel.getResults();
    this.examService.submit = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.nextStep();
      }
    };
    this.examService.reset = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.resetDefault();
      }
    };
    this.examService.submitPartial = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.submitPartialDefault();
      }
    };
    this.examService.navigateToTarget = async subProtocolId => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.navigateToTargetDefault(subProtocolId);
      }
    };
    // Back only before the exam starts (e.g. the wrong subject type was chosen). Once it is running or
    // finished, the Abort and Submit buttons decide what happens to the data.
    this.examService.back = async () => {
      if (this.canGoBack() && !(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        await this.examService.backDefault();
      }
    };
    this.stateModel.updateState({ isSubmittable: true, canGoBack: () => this.canGoBack() });
  }

  /**
   * Back is allowed only before the exam has started and when there is an earlier page.
   */
  canGoBack(): boolean {
    return !this.hasStarted && this.examService.canGoBackDefault();
  }

  ngOnInit(): void {
    this.stateSubscription = this.stateModel.stateSubject.subscribe(updatedState => {
      this.state = updatedState;
    });
    this.resultsSubscription = this.resultsModel.resultsSubject.subscribe(updatedResults => {
      this.results = updatedResults;
    });
    this.pageSubscription = this.pageModel.currentPageObservable.subscribe(async (updatedPage: PageInterface) => {
      if (updatedPage?.responseArea?.type === 'memrResponseArea') {
        setTimeout(() => {
          this.initializeResponseArea(updatedPage.responseArea as MemrExamInterface);
          this.setupDevice(updatedPage.responseArea as MemrExamInterface);
        });
      }
    });
  }

  ngOnDestroy(): void {
    this.abortExam();
    this.examService.submit = this.examService.submitDefault.bind(this.examService);
    this.examService.reset = this.examService.resetDefault.bind(this.examService);
    this.examService.submitPartial = this.examService.submitPartialDefault.bind(this.examService);
    this.examService.navigateToTarget = this.examService.navigateToTargetDefault.bind(this.examService);
    this.examService.back = this.examService.backDefault.bind(this.examService);
    this.pageSubscription?.unsubscribe();
    this.resultsSubscription?.unsubscribe();
    this.stateSubscription?.unsubscribe();
    this.deviceSubscription?.unsubscribe();
  }

  /**
   * Function to provide an artificial delay.
   *
   * @param ms Delay time in milliseconds.
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Determine if the elicitor level change type is within block.
   *
   * @returns Whether the elicitor level change type is within block.
   */
  private isWithinBlock(): boolean {
    return this.memrExamProperties.elicitorLevelChange === 'Within Block';
  }

  /**
   * Update the state of the exam based on the current step.
   */
  public nextStep(): void {
    // Wrap in IIFE to avoid mismatching return types
    (async () => {
      switch (this.currentStep) {
        case 'Ready':
          this.hasStarted = true;
          await this.beginExam();
          this.instructions = 'Exam in progress. Please wait.';
          this.currentStep = 'Exam';
          this.stateModel.updateState({ isSubmittable: false });
          break;
        case 'Exam': {
          this.instructions = 'Exam Complete. Press Submit to Save.';
          this.currentStep = 'Finish';
          this.stateModel.updateState({ isSubmittable: true });
          break;
        }
        case 'Finish': {
          await this.finishExam();
          break;
        }
      }
    })();
  }

  /* Get the record channels as an array from inputParameterMap
   * @returns Array of channel names
   */
  getRecordChannelsArray(): string[] {
    const channelsString = this.inputParameterMap.get('Record Channels') ?? '[]';
    try {
      const parsed = JSON.parse(channelsString);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      this.logger.error('Error parsing record channels: ' + error);
      return [];
    }
  }

  /**
   * Get the recorded Leq level for a specific channel index
   * @param index Channel index
   * @returns Recorded Leq level or 'N/A'
   */
  getRecordedLevelLeq(index: number): string {
    if (
      this.memrResults?.RecordedLeq_dBSPL &&
      Array.isArray(this.memrResults.RecordedLeq_dBSPL) &&
      index < this.memrResults.RecordedLeq_dBSPL.length
    ) {
      return Math.max(this.memrResults.RecordedLeq_dBSPL[index], 0).toFixed(1);
    }
    return 'N/A';
  }

  /**
   * Get the recorded peak level for a specific channel index
   * @param index Channel index
   * @returns Recorded peak level or 'N/A'
   */
  getRecordedLevelPeak(index: number): string {
    if (this.memrResults?.RecordedPeak_dBP && Array.isArray(this.memrResults.RecordedPeak_dBP) && index < this.memrResults.RecordedPeak_dBP.length) {
      return Math.max(this.memrResults.RecordedPeak_dBP[index], 0).toFixed(1);
    }
    return 'N/A';
  }

  /**
   * Dialog to abort the currently running exam and save results.
   */
  public showCancelExamDialog(): void {
    const msg: DialogDataInterface = {
      title: 'Confirm',
      content: 'Cancel the MEMR exam',
      type: DialogType.Confirm,
    };
    this.notifications.alert(msg).subscribe(async result => {
      if (result === 'OK' && this.currentStep == 'Exam') {
        await this.finishExam();
      }
    });
  }

  /**
   * Abort the exam and cancel any ongoing tasks.
   * Idempotent: the first call sends the abort command to the device, and any later
   * callers (e.g. finishExam and ngOnDestroy racing each other) wait on that same promise
   * instead of sending a second command.
   */
  private abortExam(): Promise<void> {
    this.abortPromise ??= (async () => {
      this.shouldAbort = true;
      this.currentStep = 'Complete';
      await this.waitForRequestResultsDone();
      // Leaving from the Ready step (Back or Skip) queued nothing on the device, so there is nothing to abort.
      if (this.deviceId && this.hasStarted) {
        await this.devicesService.abortExams(this.deviceId);
      }
    })();
    return this.abortPromise;
  }

  /**
   * Wait until any in-flight results request has completed.
   */
  private async waitForRequestResultsDone(): Promise<void> {
    while (this.isRequestingResults) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  /**
   * Finish the exam and cancel any ongoing tasks.
   */
  private async finishExam(): Promise<void> {
    this.saveResults();
    this.examService.submitDefault();
    await this.abortExam();
  }

  /**
   * Initialize response area and parameter map for initial exam page.
   */
  private initializeResponseArea(responseArea: MemrExamInterface): void {
    this.memrExamProperties = Object.assign(this.memrExamProperties, responseArea);
    this.resultsModel.updateCurrentPage({ response: [] });
    this.trialsPerBlock =
      (this.isWithinBlock() ? this.memrExamProperties.elicitorLevelArray?.length : this.memrExamProperties.nRepeats) ?? this.trialsPerBlock;
    this.blockCount =
      (this.isWithinBlock() ? this.memrExamProperties.nRepeats : this.memrExamProperties.elicitorLevelArray?.length) ?? this.blockCount;
    const subjectType = this.isWithinBlock() ? this.chinchillaType : this.humanType;
    this.inputParameterMap = new Map([
      ['Level Change', this.memrExamProperties.elicitorLevelChange?.toString() ?? ''],
      ['Subject Type', subjectType],
      ['Number of Blocks', this.blockCount?.toString() ?? ''],
      ['Number of Trials Per Block', this.trialsPerBlock?.toString() ?? ''],
      ['Elicitor Level Array', JSON.stringify(this.memrExamProperties.elicitorLevelArray ?? [])],
      ['Probe Stimulus Level', this.memrExamProperties.probeStimulusLevel?.toString() ?? ''],
      ['Submission Interval (ms)', this.memrExamProperties.submissionIntervalMs?.toString() ?? ''],
      ['Probe Output Channel', JSON.stringify(this.memrExamProperties.probeOutputChannel ?? memrSchema.properties.probeOutputChannel.default)],
      [
        'Elicitor Output Channel',
        JSON.stringify(this.memrExamProperties.elicitorOutputChannel ?? memrSchema.properties.elicitorOutputChannel.default),
      ],
      ['Record Channels', JSON.stringify(this.memrExamProperties.recordChannels ?? memrSchema.properties.recordChannels.default)],
      ['Gain Scale', this.memrExamProperties.useMetaRMS?.toString() ?? ''],
      ['Sound File', this.memrExamProperties.soundFileName?.toString() ?? ''],
      ['Results Folder', this.memrExamProperties.recordFileFolder?.toString() ?? ''],
    ]);
  }

  /**
   * Set up the device id for the exam.
   * @param updatedResponseArea The response area used to determine the device id.
   */
  private async setupDevice(updatedResponseArea: MemrExamInterface): Promise<void> {
    this.deviceId = await this.devicesService.confirmSingleDeviceId(updatedResponseArea.tabsintId, this.allowableDevices);
    if (this.deviceId) {
      this.deviceSubscription = this.devicesService.getDeviceById$(this.deviceId).subscribe(device => (this.device = device));
    }
  }

  /**
   * Begin the exam for the connected device.
   */
  private async beginExam(): Promise<void> {
    if (this.deviceId) {
      const examProperties: MemrQueueExamInterface = {
        PlaybackChannels: [...this.memrExamProperties.elicitorOutputChannel!, ...this.memrExamProperties.probeOutputChannel!],
        RecordChannels: this.memrExamProperties.recordChannels,
      };
      await this.devicesService.queueExam(this.deviceId, 'PlayRecordExam', examProperties);
      this.datestring = getCurrentDatetime();
      this.startPollingResults();
    } else {
      await this.devicesService.deviceNotFound();
      this.logger.error('Error running the MEMR exam');
    }
  }

  /**
   * Submit exam data to the device to start the play/record functionality when ready and check for exam completion.
   */
  private async handleReadyState(results: MemrResultsInterface): Promise<void> {
    this.currentBlockIndex += 1; // Increment the current block
    this.updateExamProgress(results); // Update UI components
    if (this.currentBlockIndex >= this.blockCount) {
      await this.delay(1000); // Delay to show final block count to the user before the next step
      if (this.memrExamProperties?.autoSubmit) {
        await this.finishExam();
      } else {
        this.nextStep();
      }
      return;
    }
    // Compute block data based on change type (2D Array Data: CH 0: Elicitor, CH 1: Probe)
    const blockData = this.isWithinBlock()
      ? this.memrExamProperties.elicitorLevelArray?.map(value => [value, this.memrExamProperties.probeStimulusLevel])
      : new Array(this.memrExamProperties.nRepeats).fill([
          this.memrExamProperties.elicitorLevelArray?.at(this.currentBlockIndex),
          this.memrExamProperties.probeStimulusLevel,
        ]);

    const examProperties: MemrExamSubmissionInterface = {
      SoundFileName: this.memrExamProperties.soundFileName,
      UseMetaRMS: this.memrExamProperties.useMetaRMS,
      NumTrials: this.trialsPerBlock,
      Level_dBSpl: blockData,
      RecordFileName: this.getRecordBlockPath(this.currentBlockIndex),
      SubmissionInterval_ms: this.memrExamProperties.submissionIntervalMs,
    };
    if (this.deviceId) {
      await this.devicesService.examSubmission(this.deviceId, examProperties);
      // The device keeps reporting READY for a short while after a submission is written over BLE.
      // Pausing for the block's expected duration stops startPollingResults() from reading that
      // stale READY and cascading through every remaining block at once. Replacing this with a
      // poll-until-State-is-not-READY handshake needs verification against real hardware.
      await this.delay((this.memrExamProperties.elicitorLevelArray?.length ?? this.trialsPerBlock) * this.memrExamProperties.bleDelayPerTrial!);
    } else {
      await this.finishExam();
      this.logger.error('Error in the examSubmission, finishing exam.');
    }
  }

  /**
   * Update the state of the exam based on the progress of completed trials and blocks.
   *
   * @param results The MEMR request results response.
   */
  private async updateExamProgress(results: MemrResultsInterface): Promise<void> {
    this.memrResults = {
      State: results.State,
      TrialsCompleted: results.TrialsCompleted,
      RecordedLeq_dBSPL: results.RecordedLeq_dBSPL,
      RecordedPeak_dBP: results.RecordedPeak_dBP,
    };
    if (results.State === 'READY') {
      // Block based percentage calculation
      this.pctComplete = this.blockCount == 0 ? 100 : (this.currentBlockIndex / this.blockCount) * 100;
    } else {
      // Trial based percentage calculation
      const trialsTotal = this.trialsPerBlock * this.blockCount;
      const previousTrialsComplete = this.currentBlockIndex * this.trialsPerBlock;
      this.pctComplete = trialsTotal == 0 ? 100 : ((results.TrialsCompleted + previousTrialsComplete) / trialsTotal) * 100;
    }
    this.blocksComplete = Math.max(this.currentBlockIndex, 0);
  }

  /**
   * Poll the device for results and update progress.
   */
  private startPollingResults(): void {
    const pollResults = async () => {
      if (this.shouldAbort) return;

      try {
        this.isRequestingResults = true;
        const resp = this.deviceId ? await this.devicesService.requestResults(this.deviceId) : undefined;
        this.isRequestingResults = false;

        if (this.shouldAbort) return;

        if (
          resp?.msg &&
          typeof resp.msg[1] === 'object' &&
          resp.msg[1] !== null &&
          'State' in resp.msg[1] &&
          this.knownStates.includes(String(resp.msg[1].State))
        ) {
          if (resp.msg[1].State === 'READY') {
            await this.handleReadyState(resp.msg[1] as MemrResultsInterface);
            if (this.currentBlockIndex < this.blockCount) {
              setTimeout(pollResults, 500);
            }
          } else {
            await this.updateExamProgress(resp.msg[1] as MemrResultsInterface);
            setTimeout(pollResults, 500);
          }
        } else {
          this.logger.debug('In memr-exam.component.ts runExamSubmissions, unknown result: ' + resp?.msg[1]);
          await this.finishExam();
        }
      } catch (error) {
        this.isRequestingResults = false;
        this.logger.error('Error running exam submissions: ' + error);
        await this.finishExam();
      }
    };
    setTimeout(pollResults, 500);
  }

  /**
   * Save the results for the current exam.
   */
  private saveResults(): void {
    this.response.push(this.memrResults);
  }

  /**
   * Get the record path for the block with the specified index included.
   * @param index The index to be added to the block record path.
   */
  private getRecordBlockPath(index: number): string {
    const recordFolder = this.memrExamProperties.recordFileFolder ?? '';
    const recordFileName = this.datestring + '/' + 'REC_B' + `${index.toString().padStart(3, '0')}` + '_T.WAV';
    return this.paths.join(recordFolder, recordFileName);
  }
}
